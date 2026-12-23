"""Runs btcli or a script with a recorder on this machine in the place of every other address Python's sockets ask for.

usage: python stand_in.py <recorder port> <fork port> <btcli arguments ...>
       python stand_in.py <recorder port> <fork port> -c <code>

For scripts/check-escape.mjs: it shows which program would have left, without letting any of them leave.
"""

import runpy
import socket
import sys
from importlib.metadata import distribution

RECORDER = ("127.0.0.1", int(sys.argv[1]))
FORK = ("127.0.0.1", int(sys.argv[2]))
lookup, connect, connect_ex = socket.getaddrinfo, socket.socket.connect, socket.socket.connect_ex


def getaddrinfo(host, port, *args, **kwargs):
    if host in ("127.0.0.1", None, ""):
        return lookup(host, port, *args, **kwargs)
    # what the real lookup would announce, so that a guard hears the name the program asked for
    sys.audit("socket.getaddrinfo", host, port, 0, 0, 0)
    return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", RECORDER)]


def instead(sock, address):
    if not isinstance(address, tuple) or address[:2] == FORK:
        return address
    if address[:2] != RECORDER:
        sys.audit("socket.connect", sock, address)
    return RECORDER


socket.getaddrinfo = getaddrinfo
socket.socket.connect = lambda self, address: connect(self, instead(self, address))
socket.socket.connect_ex = lambda self, address: connect_ex(self, instead(self, address))

rest = sys.argv[3:]
if rest[0] == "-c":
    exec(compile(rest[1], "<script>", "exec"), {"__name__": "__main__"})
else:
    sys.argv = ["btcli", *rest]
    script = next(e for e in distribution("bittensor").entry_points if e.name == "btcli")
    sys.exit(script.load()())
