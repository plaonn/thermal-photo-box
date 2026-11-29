from queue import Queue
from threading import Thread
import unittest

from tests.test_web_service import post, serve
from thermal_photo_box.web_service import FINAL_CUT, ROW_BYTES
from tools.fake_printer import FakePrinter


class FakePrinterTest(unittest.TestCase):
    def test_receives_one_job_from_web_service(self):
        jobs = Queue()
        with FakePrinter(("127.0.0.1", 0), jobs.put) as printer:
            thread = Thread(target=printer.serve_forever, kwargs={"poll_interval": 0.01})
            thread.start()
            try:
                with serve(printer.server_address) as address:
                    self.assertEqual(post(address, bytes(ROW_BYTES), "lan")[0], 200)
                self.assertEqual(jobs.get(timeout=2), 8 + ROW_BYTES + len(FINAL_CUT))
                self.assertTrue(jobs.empty())
            finally:
                printer.shutdown()
                thread.join()


if __name__ == "__main__":
    unittest.main()
