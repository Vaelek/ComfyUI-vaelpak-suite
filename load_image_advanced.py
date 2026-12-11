import os
import io
import logging
from typing import List, Tuple

import numpy as np
import torch
from PIL import Image, ImageOps
from aiohttp import web

import folder_paths
from server import PromptServer

logger = logging.getLogger(__name__)


def _sorted_ci(items: List[str]) -> List[str]:
    return sorted(items, key=lambda x: x.lower())


def _input_path(*parts: str) -> str:
    base = folder_paths.get_input_directory()
    path = os.path.abspath(os.path.join(base, *parts))
    if not folder_paths.is_within_directory(base, path):
        raise ValueError("Invalid input path")
    return path


def list_level1_folders_and_root_files(base_path: str) -> Tuple[List[str], List[str]]:
    if not os.path.exists(base_path):
        return [], []

    folders: List[str] = []
    root_files: List[str] = []
    valid_ext = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff", ".tif", ".gif"}

    for name in os.listdir(base_path):
        if name.startswith("."):
            continue
        full = os.path.join(base_path, name)
        if os.path.isdir(full):
            folders.append(name)
        elif os.path.isfile(full):
            ext = os.path.splitext(name.lower())[1]
            if ext in valid_ext:
                root_files.append(name)

    return _sorted_ci(folders), _sorted_ci(root_files)


def list_child_folders(base_path: str, parent: str) -> List[str]:
    if not parent:
        return []
    parent_path = os.path.join(base_path, parent)
    if not os.path.exists(parent_path):
        return []
    folders: List[str] = []
    for name in os.listdir(parent_path):
        if name.startswith("."):
            continue
        full = os.path.join(parent_path, name)
        if os.path.isdir(full):
            folders.append(name)
    return _sorted_ci(folders)


def list_files_in_folder(base_path: str, rel_folder: str) -> List[str]:
    valid_ext = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff", ".tif", ".gif"}
    folder_path = os.path.join(base_path, rel_folder) if rel_folder else base_path
    if not os.path.exists(folder_path):
        return []
    files: List[str] = []
    for name in os.listdir(folder_path):
        full = os.path.join(folder_path, name)
        if os.path.isfile(full):
            ext = os.path.splitext(name.lower())[1]
            if ext in valid_ext:
                files.append(name)
    return _sorted_ci(files)


def process_image(
    file_path: str,
    load_mask: bool = True,
    enable_crop: bool = False,
    crop_left: int = 0,
    crop_right: int = 0,
    crop_top: int = 0,
    crop_bottom: int = 0,
    enable_pad: bool = False,
    pad_left: int = 0,
    pad_right: int = 0,
    pad_top: int = 0,
    pad_bottom: int = 0,
    pad_color: str = "#808080",
):
    with Image.open(file_path) as img:
        # Normalize orientation
        img = ImageOps.exif_transpose(img)

        # -----------------------------
        # CROP (PIL-level)
        # -----------------------------
        if enable_crop:
            w, h = img.size

            left = max(0, int(crop_left))
            top = max(0, int(crop_top))
            right = max(0, w - int(crop_right))
            bottom = max(0, h - int(crop_bottom))

            # Only crop if valid box
            if right > left and bottom > top:
                img = img.crop((left, top, right, bottom))

        # -----------------------------
        # PAD (PIL-level)
        # -----------------------------
        if enable_pad:
            pl = max(0, int(pad_left))
            pr = max(0, int(pad_right))
            pt = max(0, int(pad_top))
            pb = max(0, int(pad_bottom))

            if pl or pr or pt or pb:
                # Parse hex color
                color = pad_color.strip()
                if color.startswith("#"):
                    color = color[1:]
                if len(color) == 3:
                    color = "".join([c * 2 for c in color])

                try:
                    r = int(color[0:2], 16)
                    g = int(color[2:4], 16)
                    b = int(color[4:6], 16)
                    fill_color = (r, g, b)
                except Exception:
                    fill_color = (128, 128, 128)

                img = ImageOps.expand(img, border=(pl, pt, pr, pb), fill=fill_color)

        # -----------------------------
        # MASK + RGB conversion
        # -----------------------------
        mask_array = None

        if img.mode == "RGBA" and load_mask:
            mask_array = np.array(img.getchannel("A"))
            mask_array = 255 - mask_array
            img = img.convert("RGB")

        elif img.mode == "P":
            if "transparency" in img.info:
                img = img.convert("RGBA")
                if load_mask:
                    mask_array = np.array(img.getchannel("A"))
                    mask_array = 255 - mask_array
                img = img.convert("RGB")
            else:
                img = img.convert("RGB")

        elif img.mode == "L":
            img = img.convert("RGB")

        elif img.mode != "RGB":
            img = img.convert("RGB")

        # -----------------------------
        # Convert to tensor
        # -----------------------------
        image_array = np.array(img, dtype=np.float32) / 255.0

        if len(image_array.shape) == 2:
            image_array = np.stack([image_array] * 3, axis=-1)

        h, w = image_array.shape[0], image_array.shape[1]

        image_tensor = torch.from_numpy(image_array).unsqueeze(0)

        # Mask tensor
        if load_mask and mask_array is not None:
            mask_tensor = torch.from_numpy(mask_array.astype(np.float32) / 255.0).unsqueeze(0)
        else:
            mask_tensor = torch.ones((1, h, w), dtype=torch.float32)

        return image_tensor, mask_tensor, w, h




class LoadImageAdvanced:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "selected_path": ("STRING", {"default": "", "multiline": False}),
            },
            "optional": {
                "enable_crop": ("BOOLEAN", {"default": False, "interactive": True}),
                "crop_left": ("INT", {"default": 0, "min": 0}),
                "crop_right": ("INT", {"default": 0, "min": 0}),
                "crop_top": ("INT", {"default": 0, "min": 0}),
                "crop_bottom": ("INT", {"default": 0, "min": 0}),

                "enable_pad": ("BOOLEAN", {"default": False, "interactive": True}),
                "pad_left": ("INT", {"default": 0, "min": 0}),
                "pad_right": ("INT", {"default": 0, "min": 0}),
                "pad_top": ("INT", {"default": 0, "min": 0}),
                "pad_bottom": ("INT", {"default": 0, "min": 0}),
                "pad_color": ("STRING", {"default": "#808080", "multiline": False}),
            }
        }

    RETURN_TYPES = ("IMAGE", "MASK", "STRING", "INT", "INT")
    RETURN_NAMES = ("image", "mask", "filename", "width", "height")
    FUNCTION = "load"
    CATEGORY = "Vaelpak/image"


    def load(
        self,
        selected_path: str,
        enable_crop: bool = False,
        crop_left: int = 0,
        crop_right: int = 0,
        crop_top: int = 0,
        crop_bottom: int = 0,
        enable_pad: bool = False,
        pad_left: int = 0,
        pad_right: int = 0,
        pad_top: int = 0,
        pad_bottom: int = 0,
        pad_color: str = "#808080",
    ):
        if not selected_path:
            raise RuntimeError("No image selected in Load Image (Advanced).")

        full_path = _input_path(selected_path)
        if not os.path.exists(full_path):
            raise RuntimeError(f"Selected image does not exist: {selected_path}")

        image, mask, w, h = process_image(
            full_path,
            load_mask=True,
            enable_crop=enable_crop,
            crop_left=crop_left,
            crop_right=crop_right,
            crop_top=crop_top,
            crop_bottom=crop_bottom,
            enable_pad=enable_pad,
            pad_left=pad_left,
            pad_right=pad_right,
            pad_top=pad_top,
            pad_bottom=pad_bottom,
            pad_color=pad_color,
        )
        filename = os.path.basename(full_path)
        return (image, mask, filename, w, h)



NODE_CLASS_MAPPINGS = {
    "LoadImageAdvanced": LoadImageAdvanced,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "LoadImageAdvanced": "Load Image (Advanced)",
}


@PromptServer.instance.routes.get("/lia/folders_root")
async def lia_folders_root(request):
    base = folder_paths.get_input_directory()
    folders, root_files = list_level1_folders_and_root_files(base)
    return web.json_response({"folders": folders, "root_files": root_files})


@PromptServer.instance.routes.get("/lia/folders_child")
async def lia_folders_child(request):
    parent = request.query.get("parent", "")
    try:
        _input_path(parent)
    except ValueError:
        return web.json_response({"error": "Invalid folder"}, status=400)
    base = folder_paths.get_input_directory()
    folders = list_child_folders(base, parent)
    return web.json_response({"folders": folders})

@PromptServer.instance.routes.post("/lia/create_folder")
async def create_folder(request):
    data = await request.json()
    folder = data.get("folder")

    if not folder:
        return web.json_response({"error": "Missing folder"}, status=400)

    try:
        target = _input_path(folder)
    except ValueError:
        return web.json_response({"error": "Invalid folder"}, status=400)

    os.makedirs(target, exist_ok=True)

    return web.json_response({"ok": True})

@PromptServer.instance.routes.get("/lia/files")
async def lia_files(request):
    folder = request.query.get("folder", "")
    try:
        _input_path(folder)
    except ValueError:
        return web.json_response({"error": "Invalid folder"}, status=400)
    base = folder_paths.get_input_directory()
    files = list_files_in_folder(base, folder)
    return web.json_response({"files": files})


@PromptServer.instance.routes.get("/lia/thumb")
async def lia_thumb(request):
    folder = request.query.get("folder", "")
    filename = request.query.get("file", "")

    try:
        full_path = _input_path(folder, filename)
    except ValueError:
        return web.Response(status=400)

    if not os.path.exists(full_path):
        return web.Response(status=404)

    try:
        img = Image.open(full_path)
        img = ImageOps.exif_transpose(img)
        img.thumbnail((256, 256), Image.LANCZOS)

        buf = io.BytesIO()
        img.save(buf, format="PNG")
        buf.seek(0)
        return web.Response(body=buf.read(), content_type="image/png")
    except Exception as e:
        logger.error(f"LIA thumb error: {e}")
        return web.Response(status=500)


@PromptServer.instance.routes.post("/lia/upload")
async def upload(request):
    reader = await request.multipart()

    # Read file
    field = await reader.next()
    assert field.name == "image"
    file_data = await field.read()

    # Optional filename
    filename = field.filename

    # Optional subfolder
    subfolder = ""
    async for part in reader:
        if part.name == "subfolder":
            subfolder = (await part.text()).strip()
        elif part.name == "filename":
            filename = (await part.text()).strip()

    try:
        full_path = _input_path(subfolder, filename)
    except ValueError:
        return web.json_response({"error": "Invalid path"}, status=400)

    folder_path = os.path.dirname(full_path)
    os.makedirs(folder_path, exist_ok=True)

    with open(full_path, "wb") as f:
        f.write(file_data)

    return web.json_response({
        "folder": subfolder,
        "filename": filename
    })
