"""Private test protocol fixture: synthetic traffic, ephemeral TLS and only localhost."""
from pathlib import Path
import select
import socket
import ssl
import subprocess
import sys
import time

root = Path(sys.argv[1])
program = sys.argv[2]
test_playpath = sys.argv[3]
reject = sys.argv[4] == "deny"
cert, key = root / "localhost.pem", root / "key.pem"
subprocess.run(
    ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
     "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
     "-keyout", str(key), "-out", str(cert)],
    check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
)

def address(listener):
    return listener.getsockname()[1]

with socket.socket() as reserve:
    reserve.bind(("127.0.0.1", 0))
    upstream_port = address(reserve)
upstream_url = f"rtmp://127.0.0.1:{upstream_port}/app"
server = subprocess.Popen(
    [program, "-y", "-hide_banner", "-loglevel", "quiet", "-listen", "1", "-timeout", "6",
     "-rtmp_playpath", test_playpath, "-i", upstream_url, "-c", "copy", str(root / "seen.mp4")],
    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
)
wire = bytearray()

def saw_publish(data):
    marker = b"\x02\x00\x07publish"
    idx = data.find(marker)
    if idx < 0:
        return False
    tail = idx + len(marker) + 10  # AMF0 transaction number and command object null.
    return len(data) >= tail + 2 + 1 + len(test_playpath)

def relay(client, upstream):
    while len(wire) < 8 * 1024 * 1024:
        ready, _, _ = select.select([client, upstream], [], [], 4)
        if client.pending() and client not in ready:
            ready.insert(0, client)
        if not ready:
            break
        for source in ready:
            payload = source.recv(65536)
            if not payload:
                return
            if source is client:
                wire.extend(payload)
                if reject and saw_publish(wire):
                    return
            destination = upstream if source is client else client
            destination.sendall(payload)

try:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(7)
        time.sleep(0.18)
        (root / "ready").write_text(str(address(listener)))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        raw, _ = listener.accept()
        with context.wrap_socket(raw, server_side=True) as test_client:
            test_client.settimeout(5)
            with socket.create_connection(("127.0.0.1", upstream_port), timeout=5) as upstream:
                relay(test_client, upstream)
except (OSError, ssl.SSLError):
    pass
finally:
    (root / "wire.bin").write_bytes(wire)
    try:
        server.wait(timeout=4)
    except subprocess.TimeoutExpired:
        server.kill()
        server.wait()
