"""Small environment-based configuration; no credentials are needed."""

from dataclasses import dataclass, field
from ipaddress import ip_address
import os
import re
from pathlib import Path
from typing import Mapping
from urllib.parse import urlsplit


@dataclass(frozen=True)
class Settings:
    host: str = "127.0.0.1"
    port: int = 8000
    data_dir: Path = field(default_factory=lambda: Path(".runtime"))
    inference_threads: int = 4
    trusted_hosts: tuple[str, ...] = ()
    notion_origin: str = ""
    notion_owner: str = ""

    def __post_init__(self) -> None:
        try:
            loopback = self.host == "localhost" or ip_address(self.host).is_loopback
        except ValueError:
            loopback = False
        if not loopback:
            raise ValueError("host must be a loopback address or localhost")
        if not 1 <= self.port <= 65535:
            raise ValueError("port must be between 1 and 65535")
        if type(self.inference_threads) is not int or not 1 <= self.inference_threads <= 4:
            raise ValueError("inference threads must be between 1 and 4")
        label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
        if not isinstance(self.trusted_hosts, tuple) or any(
            not isinstance(host, str) or len(host) > 253 or not re.fullmatch(rf"{label}(?:\.{label})*", host)
            for host in self.trusted_hosts
        ):
            raise ValueError("trusted hosts must be exact lowercase hostnames without ports or wildcards")
        if self.notion_origin or self.notion_owner:
            url = urlsplit(self.notion_origin)
            if (not self.notion_owner or not url.hostname or not url.hostname.endswith(".ts.net")
                    or url.hostname not in self.trusted_hosts or url.port == 0
                    or self.notion_origin != f"https://{url.hostname}" + (f":{url.port}" if url.port else "")):
                raise ValueError("Notion sign-in requires a trusted Tailscale HTTPS origin and owner login")
        object.__setattr__(self, "data_dir", Path(self.data_dir).expanduser().resolve())

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Settings":
        values = os.environ if env is None else env
        try:
            port = int(values.get("CHAPTERCAST_PORT", "8000"))
        except ValueError as exc:
            raise ValueError("port must be an integer between 1 and 65535") from exc
        return cls(
            host=values.get("CHAPTERCAST_HOST", "127.0.0.1"),
            port=port,
            data_dir=Path(values.get("CHAPTERCAST_DATA_DIR", ".runtime")),
            inference_threads=int(values.get("CHAPTERCAST_INFERENCE_THREADS", "4")),
            notion_origin=values.get("CHAPTERCAST_NOTION_ORIGIN", ""),
            notion_owner=values.get("CHAPTERCAST_NOTION_OWNER", ""),
            trusted_hosts=tuple(host.strip() for host in values.get("CHAPTERCAST_TRUSTED_HOSTS", "").split(",") if host.strip()),
        )
