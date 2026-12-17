import os
import unittest
from unittest.mock import patch

import publish_crux as sync


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("builtins.print"))
        self.data = b"# OneHook\n"
        self.blob = self.patch("blob")
        self.git = self.patch("git")
        self.git.side_effect = [b"", b"100644 blob abc\tCRUX.md", self.data]

    def patch(self, name):
        p = patch.object(sync, name)
        self.addCleanup(p.stop)
        return p.start()

    def publish(self, initial, after=None):
        self.blob.side_effect = [initial, (None, None), (after, '"new"')]
        sync.publish("abc", self.data, "test")

    def test_replaces_only_observed_version_and_reads_back_exact_bytes(self):
        self.publish((b"old", '"old"'), self.data)
        self.assertEqual(self.blob.call_count, 3)
        args = self.blob.call_args_list[1].args
        self.assertEqual(args[1:3], ("PUT", self.data))
        self.assertEqual(args[3]["If-Match"], '"old"')
        self.assertEqual(self.blob.call_args.args, ("test",))

    def test_first_upload_cannot_clobber_another_run(self):
        self.publish((None, None), self.data)
        self.assertEqual(self.blob.call_args_list[1].args[3]["If-None-Match"], "*")

    def test_readback_mismatch_fails(self):
        with self.assertRaisesRegex(RuntimeError, "readback"):
            self.publish((b"old", '"old"'), b"wrong")

    def test_missing_etag_fails_closed(self):
        with self.assertRaisesRegex(RuntimeError, "ETag"):
            self.publish((b"old", None))
        self.assertEqual(self.blob.call_count, 1)

    def test_same_content_verifies_without_write(self):
        self.publish((self.data, '"same"'))
        self.assertEqual(self.blob.call_count, 1)

    def test_delayed_run_cannot_revert_newer_context(self):
        self.git.side_effect = [b"", b"100644 blob def\tCRUX.md", b"newer"]
        self.publish((b"newer", '"new"'))
        self.assertEqual(self.blob.call_count, 1)

    def test_refuses_missing_symlink_empty_and_invalid_utf8(self):
        for entry, body in [(b"", b""), (b"120000 blob", b"other"),
                            (b"100644 blob abc", b" \n"), (b"100644 blob abc", b"\xff")]:
            self.git.side_effect = [entry, body]
            with self.assertRaises(ValueError):
                sync.context("HEAD")

    def test_refuses_wrong_source_before_getting_token(self):
        for repo, branch in [("fork/OneHookClient", sync.MAIN), (sync.REPO, "refs/heads/dev"),
                             (sync.REPO, sync.MAIN)]:
            self.git.side_effect = [b"wrong-sha"]
            with patch.dict(os.environ, BUILD_REPOSITORY_NAME=repo, BUILD_SOURCEBRANCH=branch,
                            BUILD_SOURCEVERSION="abc"), self.assertRaises(RuntimeError):
                sync.main()
            self.blob.assert_not_called()


class StorageTests(unittest.TestCase):
    @patch("http.client.HTTPSConnection")
    def test_only_blob_not_found_allows_creation(self, connect):
        response = connect.return_value.getresponse.return_value
        response.status = 404
        response.getheader.return_value = "BlobNotFound"
        self.assertEqual(sync.blob("test"), (None, None))
        connect.assert_called_once_with("onehookstorageag8rob.blob.core.windows.net", timeout=30)
        self.assertEqual(connect.return_value.request.call_args.args[:2], ("GET", "/codecontext/CRUX.md"))
        response.getheader.return_value = "ContainerNotFound"
        with self.assertRaisesRegex(RuntimeError, "404"):
            sync.blob("test")

    @patch("http.client.HTTPSConnection")
    def test_conflict_propagates_without_unconditional_retry(self, connect):
        connect.return_value.getresponse.return_value.status = 412
        with self.assertRaisesRegex(RuntimeError, "412"):
            sync.blob("test", "PUT", b"data", {"If-Match": '"old"'})
        self.assertEqual(connect.return_value.request.call_count, 1)
