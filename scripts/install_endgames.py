"""Install optional local resources outside the backend environment (WSL/Linux)."""

import argparse
import hashlib
import os
import subprocess
from pathlib import Path

import chess.syzygy
import httpx
from chess_workbench.config import Settings

REVISION = "1e13597c42d4858b7cfd7cfdae01e297263364b2"
ROOT = "https://tablebase.lichess.ovh/tables/standard"
WEIGHTS = {"5m": "ba14208b2992d85502f5fb501934abf6aaaeb355e9f3fdf90e326911f562524f"}


def download(client: httpx.Client, url: str, path: Path, checksum: str | None = None) -> None:
    def valid(file: Path) -> bool:
        if not file.is_file():
            return False
        with file.open("rb") as stream:
            if checksum:
                return hashlib.file_digest(stream, "sha256").hexdigest() == checksum
            if path.suffix == ".pt":
                return stream.read(2) == b"PK" and file.stat().st_size > 1000000
            return file.stat().st_size % 64 == 16 and stream.read(4) == (
                chess.Board.tbw_magic if path.suffix == ".rtbw" else chess.Board.tbz_magic
            )

    if valid(path):
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".part")
    with client.stream("GET", url) as response, tmp.open("wb") as out:
        response.raise_for_status()
        for chunk in response.iter_bytes():
            out.write(chunk)
    if not valid(tmp):
        raise ValueError(f"Invalid download for {path.name}")
    os.replace(tmp, path)
    print(path.name, flush=True)


def install() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=["5m", "23m", "79m", "none"], default="5m")
    parser.add_argument("--pieces", type=int, choices=[0, 3, 4, 5], default=5)
    args = parser.parse_args()
    settings = Settings()
    with httpx.Client(follow_redirects=True, timeout=90) as client:
        if args.model != "none":
            python = settings.maia_path / "venv/bin/python"
            if not python.exists():
                subprocess.run(
                    ["uv", "venv", "--python", "3.13", str(python.parents[1])], check=True
                )
            pip = ["uv", "pip", "install", "--python", str(python)]
            subprocess.run(
                [*pip, "torch", "--index", "https://download.pytorch.org/whl/cpu"], check=True
            )
            subprocess.run(
                [*pip, f"git+https://github.com/CSSLab/maia3.git@{REVISION}"], check=True
            )
            file = f"maia3-{args.model}.pt"
            url = (
                f"https://huggingface.co/UofTCSSLab/Maia3-{args.model.upper()}/resolve/main/{file}"
            )
            download(client, url, settings.maia_path / file, WEIGHTS.get(args.model))
        if args.pieces:
            for name in sorted(
                chess.syzygy.tablenames(piece_count=args.pieces), key=lambda n: (len(n), n)
            ):
                for directory, suffix in [("wdl", "rtbw"), ("dtz", "rtbz")]:
                    file = f"{name}.{suffix}"
                    download(
                        client, f"{ROOT}/3-4-5-{directory}/{file}", settings.syzygy_path / file
                    )


if __name__ == "__main__":
    install()
