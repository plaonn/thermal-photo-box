"""Stand in for a LAN receipt printer: accept raw TCP jobs, log their size, discard them."""
import argparse
import socketserver


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        size = 0
        while chunk := self.request.recv(65536):
            size += len(chunk)
        # The web service's status check connects and closes without sending data.
        if size:
            self.server.on_job(size)


class FakePrinter(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, address, on_job=None):
        self.on_job = on_job or (lambda size: print(f"job: {size} bytes (discarded)", flush=True))
        super().__init__(address, Handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default=19100, type=int)
    args = parser.parse_args()
    with FakePrinter(("127.0.0.1", args.port)) as server:
        print(f"fake printer on 127.0.0.1:{server.server_address[1]}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
