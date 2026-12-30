"""Fetch/export the match-engine model weights into models/ (git-ignored).

Reproduces exactly how the shipped setup was produced. Each step is independent and
skips work already done, so re-running is cheap. Anything that fails is reported and
skipped — the engine still runs (baseline / DINOv2 fallback), just with less capability.

    uv run python -m match.tools.export_models            # all steps
    uv run python -m match.tools.export_models --only seg # one step

Steps:
  seg     YOLO-seg foreground model                 -> models/yolo11n-seg.pt
  dinov2  DINOv2 ViT-S/14 generic embedder (TS)     -> models/dinov2_vits14.torchscript
  osnet   OSNet-AIN person ReID (auto-download; or convert your own) -> models/osnet_ain_x1_0.torchscript
  veri    VeRi vehicle ReID     (auto-download; or convert your own) -> models/veri_sbs_R50-ibn.torchscript
  carbrand ViT car-make classifier (needs transformers) -> models/vehicle_make.torchscript
  easyocr trigger EasyOCR model download (ANPR)     -> ~/.EasyOCR cache
  face    OpenCV YuNet face detector (portrait focus) -> models/face_detection_yunet.onnx
  voice   TinyASR speech-to-text, pack of the user's language -> models/voice/
  clip    CLIP for vehicle body types (needs transformers) -> Hugging Face cache

Dedicated person/vehicle ReID (OSNet / a VeRi-trained model) give the best identity
accuracy. If their TorchScript files are present the engine prefers them; otherwise it
uses the DINOv2 embedder, which is still far stronger than colour matching.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

MODELS = Path("models")

# Converted ReID embedders are hosted as release assets, so a fresh install is fully automatic
# (no torchreid / fast-reid, no Google Drive). Operators can still convert their own checkpoint.
_RELEASE = "https://github.com/emreyvz/overseer/releases/download/weights-v1"


def _download(url: str, dst: Path) -> bool:
    """Stream a file to dst (atomic via a .part temp). Returns False on any error, never raises."""
    import urllib.request
    tmp = dst.with_name(dst.name + ".part")
    try:
        print(f"  downloading {dst.name} (one time)...")
        with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as f:
            shutil.copyfileobj(r, f)
        tmp.replace(dst)
        return True
    except Exception:  # noqa: BLE001
        try:
            tmp.unlink()
        except OSError:
            pass
        return False


def _export_seg() -> str:
    dst = MODELS / "yolo11n-seg.pt"
    if dst.exists():
        return f"seg: already present ({dst})"
    from ultralytics import YOLO
    YOLO("yolo11n-seg.pt")                       # auto-downloads to CWD
    shutil.move("yolo11n-seg.pt", str(dst))
    return f"seg: downloaded -> {dst}"


def _export_dinov2() -> str:
    dst = MODELS / "dinov2_vits14.torchscript"
    if dst.exists():
        return f"dinov2: already present ({dst})"
    import torch
    model = torch.hub.load("facebookresearch/dinov2", "dinov2_vits14",
                           trust_repo=True).eval()
    dummy = torch.zeros(1, 3, 224, 224)
    torch.jit.trace(model, dummy).save(str(dst))
    return f"dinov2: exported -> {dst}"


def _find_osnet_ain_def() -> Path | None:
    """Locate torchreid's self-contained osnet_ain.py in site-packages. It only imports
    torch, so we load it in isolation and never trigger torchreid's heavy package init
    (which pulls tensorboard/gdown/etc.)."""
    import site
    roots = list(site.getsitepackages()) + [site.getusersitepackages()]
    for root in roots:
        for rel in ("torchreid/reid/models/osnet_ain.py", "torchreid/models/osnet_ain.py"):
            p = Path(root) / rel
            if p.exists():
                return p
    return None


def _export_osnet() -> str:
    """Provide the OSNet-AIN person-ReID TorchScript embedder. Prefers converting a checkpoint
    the operator dropped in models/ (torchreid MODEL_ZOO); otherwise downloads the ready-made
    TorchScript from the release. OSNet-AIN is domain-generalizable to unseen cameras."""
    dst = MODELS / "osnet_ain_x1_0.torchscript"
    if dst.exists():
        return f"osnet: already present ({dst})"
    ckpts = (sorted(MODELS.glob("*osnet*ain*.pth*")) or sorted(MODELS.glob("*osnet*.pth*")))
    defn = _find_osnet_ain_def()
    if ckpts and defn:                               # convert the operator's own checkpoint
        import importlib.util
        import torch
        spec = importlib.util.spec_from_file_location("osnet_ain", str(defn))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        ckpt = torch.load(str(ckpts[0]), map_location="cpu", weights_only=False)
        sd = {k.replace("module.", ""): v for k, v in ckpt["state_dict"].items()}
        n_cls = sd["classifier.weight"].shape[0]     # match the training set's class count
        model = mod.osnet_ain_x1_0(num_classes=n_cls, pretrained=False)
        missing, _ = model.load_state_dict(sd, strict=False)
        model.eval()
        with torch.no_grad():                        # eval() forward returns the embedding
            torch.jit.trace(model, torch.zeros(1, 3, 256, 128)).save(str(dst))
        return f"osnet: converted {ckpts[0].name} -> {dst} (missing keys: {len(missing)})"
    if _download(f"{_RELEASE}/osnet_ain_x1_0.torchscript", dst):
        return f"osnet: downloaded -> {dst}"
    return ("osnet: SKIPPED - download failed; check your connection, or place an "
            "OSNet-AIN .pth.tar in models/ (torchreid MODEL_ZOO) and re-run")


def _export_veri() -> str:
    """Convert a fast-reid VeRi vehicle-ReID checkpoint to TorchScript. Unlike OSNet,
    fast-reid models are built by their own framework, so this needs the fast-reid repo
    (set FASTREID_ROOT to a clone) and the checkpoint in models/. The model normalizes
    internally (raw [0,255] RGB) — the engine feeds it accordingly (match.vehicle_builtin_norm)."""
    import os
    dst = MODELS / "veri_sbs_R50-ibn.torchscript"
    if dst.exists():
        return f"veri: already present ({dst})"
    ckpts = sorted(MODELS.glob("*veri*.pth")) + sorted(MODELS.glob("*veri*.pth.tar"))
    root = os.environ.get("FASTREID_ROOT")
    if ckpts and root and Path(root, "fastreid").exists():   # convert with the operator's fast-reid
        import sys

        import torch
        sys.path.insert(0, root)
        from fastreid.config import get_cfg
        from fastreid.modeling.meta_arch import build_model
        from fastreid.utils.checkpoint import Checkpointer
        cfg = get_cfg()
        cfg.merge_from_file(str(Path(root, "configs/VeRi/sbs_R50-ibn.yml")))
        cfg.MODEL.WEIGHTS = str(ckpts[0])
        cfg.MODEL.DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
        cfg.MODEL.BACKBONE.PRETRAIN = False
        if cfg.MODEL.HEADS.POOL_LAYER == "FastGlobalAvgPool":
            cfg.MODEL.HEADS.POOL_LAYER = "GlobalAvgPool"
        cfg.freeze()
        model = build_model(cfg)
        Checkpointer(model).load(cfg.MODEL.WEIGHTS)
        if hasattr(model.backbone, "deploy"):
            model.backbone.deploy(True)
        model.eval()
        h, w = cfg.INPUT.SIZE_TEST
        dummy = torch.randn(1, 3, h, w).to(model.device)
        torch.jit.trace(model, dummy).save(str(dst))
        return f"veri: converted {ckpts[0].name} -> {dst} (raw [0,255] input, 2048-d)"
    if _download(f"{_RELEASE}/veri_sbs_R50-ibn.torchscript", dst):
        return f"veri: downloaded -> {dst}"
    return "veri: SKIPPED - download failed; check your connection"


def _export_carbrand() -> str:
    """Export a car-BRAND classifier (dima806/car_brands_image_detection: a ViT fine-tuned to
    55 makes, incl. Renault/Fiat/Peugeot/VW/Hyundai — not just US brands) to TorchScript, plus
    a sidecar labels file. Make-level (not make+model+year) is the honest, generalizable target:
    the specific model/year classifiers are US-market and date badly. Runtime needs only torch;
    transformers is required just here. `uv pip install transformers safetensors` if missing."""
    import json

    dst = MODELS / "vehicle_make.torchscript"
    labels_dst = MODELS / "vehicle_make.labels.json"
    if dst.exists() and labels_dst.exists():
        return f"carbrand: already present ({dst})"
    try:
        import torch
        from torch import nn
        from transformers import ViTForImageClassification
    except Exception as exc:  # noqa: BLE001
        return f"carbrand: SKIPPED - `uv pip install transformers safetensors` ({type(exc).__name__})"
    repo = "dima806/car_brands_image_detection"
    model = ViTForImageClassification.from_pretrained(repo).eval()
    id2label = model.config.id2label
    labels = [id2label[i] for i in range(len(id2label))]

    class _Logits(nn.Module):
        def __init__(self, m: nn.Module) -> None:
            super().__init__()
            self.m = m

        def forward(self, x):  # return the raw class logits as a plain tensor (traceable)
            return self.m(pixel_values=x).logits

    wrapped = _Logits(model).eval()
    with torch.no_grad():
        torch.jit.trace(wrapped, torch.zeros(1, 3, 224, 224)).save(str(dst))
    labels_dst.write_text(json.dumps(labels, ensure_ascii=False), encoding="utf-8")
    return f"carbrand: exported {repo} -> {dst} ({len(labels)} makes)"


def _export_easyocr() -> str:
    try:
        import easyocr
        easyocr.Reader(["en"], gpu=True, verbose=False)   # downloads + caches models
        return "easyocr: models cached (~/.EasyOCR)"
    except Exception as exc:  # noqa: BLE001
        return f"easyocr: SKIPPED - `uv pip install easyocr` ({type(exc).__name__})"


def _export_face() -> str:
    """OpenCV YuNet face detector (~0.3 MB) for the roster portrait face-focus."""
    dst = MODELS / "face_detection_yunet.onnx"
    if dst.exists():
        return f"face: already present ({dst})"
    url = ("https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/"
           "face_detection_yunet_2023mar.onnx")
    return f"face: downloaded -> {dst}" if _download(url, dst) else "face: SKIPPED - download failed"


def _system_language() -> str:
    """The user's language as a two-letter code, "" when unknown."""
    import locale
    import os
    import sys
    if sys.platform == "win32":
        import ctypes
        code = ctypes.windll.kernel32.GetUserDefaultUILanguage()
        return locale.windows_locale.get(code, "")[:2]
    env = (os.environ.get(k) for k in ("LC_ALL", "LC_MESSAGES", "LANG"))
    return next((v for v in env if v), "")[:2].lower()


def _export_voice() -> str:
    """The Operator's offline speech-to-text: the library and the pack of ONE language, the one chosen
    in the app (the desktop shell passes it as OVERSEER_LANG) or else the system's. The others are
    fetched when that language is chosen, or by hand in the Operator's voice settings."""
    import os
    from server import stt
    chosen = os.environ.get("OVERSEER_LANG", "")
    present = [p for p in stt.PACKS if stt.installed(p)]
    if present and not chosen:
        return f"voice: already present ({', '.join(present)})"
    if not stt.supported():
        return "voice: SKIPPED - no speech library for this system"
    pack = stt.pack_of(chosen or _system_language())
    if pack in present:
        return f"voice: already present ({pack})"
    print("  downloading the voice pack (one time)...")
    return f"voice: downloaded '{pack}'" if stt.download(pack) else "voice: SKIPPED - download failed"


def _export_clip() -> str:
    """Pre-fetch the CLIP model used for zero-shot vehicle body-type (sedan / hatchback / SUV / ...).
    Loaded via transformers (already a core dep for the depth model); weights cache in the HF hub.
    Model id via OVERSEER_CLIP_MODEL (default openai/clip-vit-base-patch32 ~600 MB)."""
    import os
    mid = os.environ.get("OVERSEER_CLIP_MODEL", "openai/clip-vit-base-patch32")
    try:
        from transformers import CLIPModel, CLIPProcessor
        CLIPModel.from_pretrained(mid)
        CLIPProcessor.from_pretrained(mid)
        return f"clip: cached '{mid}' (HF hub)"
    except Exception as exc:  # noqa: BLE001
        return f"clip: SKIPPED - transformers/model unavailable ({type(exc).__name__})"


_STEPS = {"seg": _export_seg, "dinov2": _export_dinov2, "osnet": _export_osnet,
          "veri": _export_veri, "carbrand": _export_carbrand, "easyocr": _export_easyocr,
          "face": _export_face, "voice": _export_voice, "clip": _export_clip}


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch/export match-engine models")
    ap.add_argument("--only", choices=list(_STEPS), default=None,
                    help="run a single step (default: all)")
    args = ap.parse_args()
    MODELS.mkdir(exist_ok=True)
    steps = [args.only] if args.only else list(_STEPS)
    for name in steps:
        try:
            print(_STEPS[name]())
        except Exception as exc:  # noqa: BLE001
            print(f"{name}: FAILED - {type(exc).__name__}: {exc}")


if __name__ == "__main__":
    main()
