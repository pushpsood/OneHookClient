"""Publish the exact Git object for Mr OneHook's gamma product context."""

import base64
import hashlib
import http.client
import os
import subprocess
from email.utils import formatdate

REPO = "pushpsood/OneHookClient"
MAIN = "refs/heads/main"
HOST = "onehookstorageag8rob.blob.core.windows.net"
PATH = "/codecontext/CRUX.md"


def git(*args):
    return subprocess.check_output(["git", *args], timeout=45)


def context(ref):
    # Read committed bytes without filters, working-tree edits or symlinks.
    if not git("ls-tree", ref, "--", "CRUX.md").startswith(b"100644 blob "):
        raise ValueError("Expected a regular CRUX.md at " + ref)
    data = git("show", ref + ":CRUX.md")
    if not data.decode("utf-8").strip():
        raise ValueError("Refusing to publish empty product context")
    return data


def blob(token, method="GET", data=None, headers=None):
    conn = http.client.HTTPSConnection(HOST, timeout=30)
    try:
        conn.request(method, PATH, data, {
            "Authorization": "Bearer " + token,
            "x-ms-version": "2023-11-03",
            "x-ms-date": formatdate(usegmt=True),
            "Cache-Control": "no-cache",
            **(headers or {}),
        })
        response = conn.getresponse()
        if response.status == 404 and method == "GET" and response.getheader("x-ms-error-code") == "BlobNotFound":
            return None, None
        if response.status != (201 if method == "PUT" else 200):
            # A concurrent write returns 412. The pipeline retries from a fresh
            # read and main check, never by removing the write precondition.
            raise RuntimeError(f"Gamma {method} failed (HTTP {response.status})")
        return response.read(), response.getheader("ETag")
    finally:
        conn.close()


def publish(commit, data, token):
    current, etag = blob(token)
    # Read the ETag BEFORE checking main. A competing publisher that wins
    # after this check invalidates our PUT, including on first publication.
    git("fetch", "--no-tags", "--depth=1", f"https://github.com/{REPO}.git", MAIN)
    if context("FETCH_HEAD") != data:
        print(f"Superseded CRUX.md at {commit}. Skipping stale publication.")
        return

    if current != data:
        if current is not None and not etag:
            raise RuntimeError("Missing ETag on existing gamma blob")
        condition = {"If-Match": etag} if current is not None else {"If-None-Match": "*"}
        blob(token, "PUT", data, {
            **condition,
            "x-ms-blob-type": "BlockBlob",
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-MD5": base64.b64encode(hashlib.md5(data, usedforsecurity=False).digest()).decode(),
            "x-ms-meta-sourcecommit": commit,
        })
        current, _ = blob(token)
        print("Uploaded gamma CRUX.md")
    else:
        print("Gamma CRUX.md already matches")
    if current != data:
        raise RuntimeError("Gamma readback differs from committed CRUX.md")
    print(f"Verified {HOST}{PATH} commit={commit} bytes={len(data)} sha256={hashlib.sha256(data).hexdigest()}")


def main():
    if os.environ["BUILD_REPOSITORY_NAME"] != REPO or os.environ["BUILD_SOURCEBRANCH"] != MAIN:
        raise RuntimeError("Expected OneHookClient main")
    commit = git("rev-parse", "HEAD").decode().strip()
    if commit != os.environ["BUILD_SOURCEVERSION"]:
        raise RuntimeError("Checkout differs from triggering commit")
    data = context("HEAD")
    token = subprocess.check_output([
        "az", "account", "get-access-token", "--resource", "https://storage.azure.com/",
        "--query", "accessToken", "-o", "tsv", "--only-show-errors",
    ], text=True, timeout=30).strip()
    publish(commit, data, token)


if __name__ == "__main__":
    main()
