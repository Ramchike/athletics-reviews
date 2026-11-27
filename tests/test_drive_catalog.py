import unittest
from unittest.mock import Mock, patch

from requests import Response

from scripts import drive


class DriveCatalogTests(unittest.TestCase):
    @patch.object(drive.requests, "get")
    def test_size_probe_closes_stream_without_reading_movie(self, get):
        for status, content_range, expected in (
            (206, "bytes 0-0/123456789", 123456789),
            (200, "", None),
            (206, "bytes 2-5/123456789", None),
            (403, "", None),
        ):
            with self.subTest(status=status, content_range=content_range):
                response = Response()
                response.status_code = status
                response.headers["Content-Range"] = content_range
                response.raw = Mock()
                get.return_value = response
                self.assertEqual(drive.size("movie"), expected)
                self.assertTrue(get.call_args.kwargs["stream"])
                self.assertEqual(get.call_args.kwargs["headers"]["Range"], "bytes=0-0")
                response.raw.read.assert_not_called()
                response.raw.close.assert_called_once()

    @patch.object(drive.requests, "get")
    def test_two_recordings_with_one_filename_stay_distinct(self, get):
        entry = '<a href="/file/d/{}/view"><span class="flip-entry-title">start.mp4</span></a>'
        get.return_value.text = "".join(entry.format(i) for i in ("clip-a", "clip-b", "clip-a"))
        self.assertEqual(drive.list_folder("folder"), [("clip-a", "start.mp4"), ("clip-b", "start.mp4")])
