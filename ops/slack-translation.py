"""Optional single-model, offline MLX service for paired Slack translation."""
import asyncio
import os
from pathlib import Path
import plistlib
import secrets
import sys
import time

root = Path(__file__).resolve().parent
model_id = "mlx-community/Qwen3-4B-Instruct-2507-4bit"

if os.getuid() == 0:
    sys.exit("Run as the unprivileged service account.")

if sys.argv[1:] == ["--plist"]:
    plistlib.dump({
        "Label": "io.github.piteser.translation",
        "LimitLoadToSessionType": "Background",
        "WorkingDirectory": str(root),
        "ProgramArguments": [str(root / "venv/bin/python"), "-I", "-B", str(root / "slack-translation.py")],
        "EnvironmentVariables": {"HOME": str(Path.home()), "PATH": "/usr/bin:/bin"},
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": 30,
        "Umask": 0o077,
        "StandardOutPath": "/dev/null",
        "StandardErrorPath": "/dev/null",
    }, sys.stdout.buffer)
    sys.exit()

os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")

import uvicorn
from mlx_lm import load, stream_generate
from starlette.applications import Starlette
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

key = (root / "key").read_bytes().strip()
if len(key) < 32 or not (root / "model/model.safetensors").is_file():
    sys.exit("Check the local key and model.")
model, tokenizer = load(str(root / "model"), tokenizer_config={"trust_remote_code": False})
inference = asyncio.Lock()


async def translate(request):
    auth = request.headers.get("authorization", "").encode()
    if "origin" in request.headers or not secrets.compare_digest(auth, b"Bearer " + key):
        return Response(status_code=401)
    try:
        if not 0 < int(request.headers.get("content-length", 0)) <= 128 * 1024:
            return Response(status_code=413)
        body = await request.json()
        messages = body["messages"]
        if (set(body) != {"model", "messages", "stream"} or body["model"] != model_id
                or body["stream"] is not False or not isinstance(messages, list)
                or [m["role"] for m in messages] != ["system", "user"]
                or any(set(m) != {"role", "content"} or not isinstance(m["content"], str)
                       for m in messages)):
            return Response(status_code=400)
    except (KeyError, TypeError, ValueError):
        return Response(status_code=400)

    # MLX and the tokenizer share state. Yield during generation to observe
    # disconnects, and discard incomplete answers without logging any requests.
    deadline = time.monotonic() + 25
    try:
        async with inference:
            if time.monotonic() >= deadline or await request.is_disconnected():
                return Response(status_code=503)
            prompt = tokenizer.apply_chat_template(messages, add_generation_prompt=True)
            if len(prompt) > 16384:
                return Response(status_code=413)
            parts = []
            for piece in stream_generate(model, tokenizer, prompt, max_tokens=2048):
                parts.append(piece.text)
                if time.monotonic() >= deadline or (len(parts) % 8 == 0 and await request.is_disconnected()):
                    return Response(status_code=503)
            if piece.finish_reason != "stop":
                return Response(status_code=503)
            answer = {"role": "assistant", "content": "".join(parts)}
            return JSONResponse({"model": model_id, "choices": [{"finish_reason": "stop", "message": answer}]})
    except Exception:
        return Response(status_code=503)


app = Starlette(routes=[Route("/v1/chat/completions", translate, methods=["POST"])])
uvicorn.run(app, host="127.0.0.1", port=48973, proxy_headers=False, access_log=False,
            log_level="warning", ws="none", limit_concurrency=12)
