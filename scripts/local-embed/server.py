#!/usr/bin/env python3
"""Local OpenAI-compatible embedding service for book-ferry.

Serves POST /v1/embeddings (and GET /health) using a local ONNX BGE model.
Uses CLS pooling + L2 normalization (BGE convention).
"""
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import onnxruntime as ort
from tokenizers import Padding, Tokenizer, Truncation

MODEL_DIR = os.environ.get("EMB_MODEL_DIR", os.path.expanduser("~/emb-model/bge-small-zh-v1.5"))
ONNX_PATH = os.path.join(MODEL_DIR, "onnx", "model.onnx")
TOK_PATH = os.path.join(MODEL_DIR, "tokenizer.json")
HOST = os.environ.get("EMB_HOST", "127.0.0.1")
PORT = int(os.environ.get("EMB_PORT", "8100"))
MAX_LEN = 512
BATCH_SIZE = int(os.environ.get("EMB_BATCH", "64"))

print(f"[emb-server] loading model from {ONNX_PATH} ...", flush=True)
_tokenizer = Tokenizer.from_file(TOK_PATH)
_tokenizer.truncation = Truncation(max_length=MAX_LEN)
_tokenizer.padding = Padding(pad_id=0, pad_token="[PAD]")
_compiled = _tokenizer.compile()

_opts = ort.SessionOptions()
_opts.intra_op_num_threads = int(os.environ.get("EMB_THREADS", "4"))
_opts.inter_op_num_threads = 1
_session = ort.InferenceSession(ONNX_PATH, sess_options=_opts, providers=["CPUExecutionProvider"])
_input_names = [i.name for i in _session.get_inputs()]
print(f"[emb-server] ready, inputs={_input_names}", flush=True)

_lock = threading.Lock()


def embed_texts(texts):
    """Return list[list[float]] (512-d, normalized)."""
    vectors = []
    for start in range(0, len(texts), BATCH_SIZE):
        batch = texts[start:start + BATCH_SIZE]
        encs = _compiled.encode_batch([str(t) for t in batch])
        ids = np.array([e.ids for e in encs], dtype=np.int64)
        mask = np.array([e.attention_mask for e in encs], dtype=np.int64)
        feeds = {"input_ids": ids, "attention_mask": mask}
        if "token_type_ids" in _input_names:
            feeds["token_type_ids"] = np.zeros_like(ids)
        with _lock:
            out = _session.run(None, feeds)[0]  # last_hidden_state [B, T, H]
        cls = out[:, 0, :]  # CLS pooling (BGE)
        norms = np.linalg.norm(cls, axis=1, keepdims=True)
        norms = np.where(norms == 0, 1, norms)
        cls = cls / norms
        vectors.extend(cls.tolist())
    return vectors


class Handler(BaseHTTPRequestHandler):
    server_version = "local-emb/1.0"

    def _send(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.rstrip("/") in ("/health", "/", "/v1/health"):
            self._send(200, {"status": "ok", "model": "bge-small-zh-v1.5", "dim": 512})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path.rstrip("/") not in ("/v1/embeddings", "/embeddings"):
            self._send(404, {"error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            inp = data.get("input")
            if isinstance(inp, str):
                texts = [inp]
            elif isinstance(inp, list):
                texts = inp
            else:
                self._send(400, {"error": "input must be string or array"})
                return
            t0 = time.time()
            vectors = embed_texts(texts)
            el = time.time() - t0
            self._send(200, {
                "object": "list",
                "data": [
                    {"object": "embedding", "index": i, "embedding": v}
                    for i, v in enumerate(vectors)
                ],
                "model": data.get("model", "bge-small-zh-v1.5"),
                "usage": {"prompt_tokens": 0, "total_tokens": 0},
                "_elapsed_s": round(el, 3),
            })
        except Exception as exc:  # noqa
            import traceback
            traceback.print_exc()
            self._send(500, {"error": str(exc)})


if __name__ == "__main__":
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[emb-server] listening on http://{HOST}:{PORT}", flush=True)
    srv.serve_forever()