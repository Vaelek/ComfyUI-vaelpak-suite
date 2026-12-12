import hashlib
import os
from typing import List, Tuple

import numpy as np
import torch
from PIL import Image, ImageOps
from aiohttp import web

import folder_paths
from server import PromptServer

MAX_UPLOAD_BYTES = 50 * 1024 * 1024


def _sorted_ci(items: List[str]) -> List[str]:
    return sorted(items, key=lambda x: x.lower())


def _input_path(*parts: str) -> str:
    base = folder_paths.get_input_directory()
    path = os.path.abspath(os.path.join(base, *parts))
    if not folder_paths.is_within_directory(base, path):
        raise ValueError("Invalid input path")
    return path


def _parse_hex_color(value: str) -> Tuple[int, int, int]:
    color = value.strip()
    if color.startswith("#"):
        color = color[1:]
    if len(color) == 3:
        color = "".join(c * 2 for c in color)
    try:
        return (int(color[0:2], 16), int(color[2:4], 16), int(color[4:6], 16))
    except ValueError:
        return (128, 128, 128)


def list_level1_folders_and_root_files(base_path: str) -> Tuple[List[str], List[str]]:
    if not os.path.exists(base_path):
        return [], []

    folders: List[str] = []
    files: List[str] = []

    for name in os.listdir(base_path):
        if name.startswith("."):
            continue
        full = os.path.join(base_path, name)
        if os.path.isdir(full):
            folders.append(name)
        elif os.path.isfile(full):
            files.append(name)

    root_files = folder_paths.filter_files_content_types(files, ["image"])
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
    folder_path = os.path.join(base_path, rel_folder) if rel_folder else base_path
    if not os.path.exists(folder_path):
        return []
    files: List[str] = []
    for name in os.listdir(folder_path):
        if name.startswith("."):
            continue
        full = os.path.join(folder_path, name)
        if os.path.isfile(full):
            files.append(name)
    return _sorted_ci(folder_paths.filter_files_content_types(files, ["image"]))


def process_image(
    file_path: str,
    load_mask: bool = True,
    enable_pad_crop: bool = False,
    left: int = 0,
    right: int = 0,
    top: int = 0,
    bottom: int = 0,
    pad_color: str = "#808080",
):
    with Image.open(file_path) as img:
        # Normalize orientation
        img = ImageOps.exif_transpose(img)

        if enable_pad_crop:
            w, h = img.size
            left = int(left)
            right = int(right)
            top = int(top)
            bottom = int(bottom)

            # Negative offsets crop, positive offsets pad. Crop first so the
            # padding is always measured from the final cropped edge.
            crop_box = (
                max(0, -left),
                max(0, -top),
                w - max(0, -right),
                h - max(0, -bottom),
            )
            if crop_box[2] > crop_box[0] and crop_box[3] > crop_box[1]:
                img = img.crop(crop_box)

            pad_left = max(0, left)
            pad_right = max(0, right)
            pad_top = max(0, top)
            pad_bottom = max(0, bottom)
            if pad_left or pad_right or pad_top or pad_bottom:
                img = ImageOps.expand(
                    img,
                    border=(pad_left, pad_top, pad_right, pad_bottom),
                    fill=_parse_hex_color(pad_color),
                )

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
            mask_tensor = torch.zeros((1, h, w), dtype=torch.float32)

        return image_tensor, mask_tensor, w, h




class LoadImageAdvanced:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "selected_path": ("STRING", {"default": "", "multiline": False}),
            },
            "optional": {
                "enable_pad_crop": ("BOOLEAN", {
                    "default": False,
                    "interactive": True,
                    "display_name": "pad / crop",
                    "tooltip": "Enable signed edge adjustments: positive values pad, negative values crop.",
                }),
                "left": ("INT", {
                    "default": 0,
                    "min": -100000,
                    "max": 100000,
                    "tooltip": "Positive pads the left edge; negative crops it.",
                }),
                "right": ("INT", {
                    "default": 0,
                    "min": -100000,
                    "max": 100000,
                    "tooltip": "Positive pads the right edge; negative crops it.",
                }),
                "top": ("INT", {
                    "default": 0,
                    "min": -100000,
                    "max": 100000,
                    "tooltip": "Positive pads the top edge; negative crops it.",
                }),
                "bottom": ("INT", {
                    "default": 0,
                    "min": -100000,
                    "max": 100000,
                    "tooltip": "Positive pads the bottom edge; negative crops it.",
                }),
                "pad_color": ("STRING", {
                    "default": "#808080",
                    "multiline": False,
                    "tooltip": "Fill color for padded edges.",
                }),
            }
        }

    RETURN_TYPES = ("IMAGE", "MASK", "STRING", "INT", "INT")
    RETURN_NAMES = ("image", "mask", "filename", "width", "height")
    FUNCTION = "load"
    CATEGORY = "Vaelpak/image"

    @classmethod
    def IS_CHANGED(cls, selected_path, **kwargs):
        try:
            full_path = _input_path(selected_path)
        except ValueError:
            return selected_path
        if not os.path.isfile(full_path):
            return selected_path

        digest = hashlib.sha256()
        with open(full_path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()


    def load(
        self,
        selected_path: str,
        enable_pad_crop: bool = False,
        left: int = 0,
        right: int = 0,
        top: int = 0,
        bottom: int = 0,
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
            enable_pad_crop=enable_pad_crop,
            left=left,
            right=right,
            top=top,
            bottom=bottom,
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


@PromptServer.instance.routes.post("/lia/upload")
async def upload(request):
    reader = await request.multipart()

    field = await reader.next()
    if field is None or field.name != "image":
        return web.json_response({"error": "Missing image"}, status=400)

    file_data = bytearray()
    while True:
        chunk = await field.read_chunk(1024 * 1024)
        if not chunk:
            break
        file_data.extend(chunk)
        if len(file_data) > MAX_UPLOAD_BYTES:
            return web.json_response({"error": "Image exceeds 50 MB"}, status=413)

    filename = field.filename

    subfolder = ""
    async for part in reader:
        if part.name == "subfolder":
            subfolder = (await part.text()).strip()
        elif part.name == "filename":
            filename = (await part.text()).strip()

    if not filename:
        return web.json_response({"error": "Missing filename"}, status=400)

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
