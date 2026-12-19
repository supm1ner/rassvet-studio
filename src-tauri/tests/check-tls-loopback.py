"""Only localhost. Verify the FFmpeg options reject untrusted and wrong-host certificates."""
from pathlib import Path
import socket, ssl, subprocess, tempfile, threading

with tempfile.TemporaryDirectory() as directory:
    directory = Path(directory)
    cert, key = directory / "cert.pem", directory / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                    "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
    for expected_name, trust, must_handshake in [
        ("localhost", "/etc/ssl/certs/ca-certificates.crt", False),
        ("wrong.test", cert, False),
        ("localhost", cert, True),
    ]:
        via = socket.socket(); via.bind(("127.0.0.1", 0)); via.listen(); via.settimeout(4)
        endpoint = f"rtmps://127.0.0.1:{via.getsockname()[1]}/app/synthetic"
        observed = []
        def accept():
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(cert, key)
            client, _ = via.accept()
            with client:
                try:
                    with context.wrap_socket(client, server_side=True) as tls:
                        observed.append(bool(tls.recv(1)))
                except ssl.SSLError:
                    observed.append(False)
        runner = threading.Thread(target=accept); runner.start()
        p = subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-nostdin",
                            "-f","lavfi","-i","testsrc2=s=320x240:r=24:d=0.1",
                            "-c:v","libx264","-f","flv","-rw_timeout","3000000","-tls_verify","1",
                            "-verifyhost",expected_name,"-ca_file",str(trust),endpoint],
                           capture_output=True, timeout=6)
        runner.join(); via.close()
        assert observed == [must_handshake], (expected_name, trust, observed, p.stderr)
    print("FFmpeg RTMPS certificate + hostname verification checked: untrusted certificate and wrong hostname denied; trusted matching peer handshakes.")
