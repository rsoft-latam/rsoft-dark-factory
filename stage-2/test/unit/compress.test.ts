import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { acceptsGzip, encode } from "../../src/http/compress.ts";

test("gzip is used only when the client lists it and does not refuse it", () => {
  for (const yes of ["gzip", "gzip, deflate, br", "br;q=1.0, GZIP;q=0.5", "deflate ,gzip ; q=0.01"]) {
    assert.equal(acceptsGzip(yes), true, yes);
  }
  for (const no of [undefined, "", "identity", "br", "gzip;q=0", "gzip; q=0.000", "x-gzip2"]) {
    assert.equal(acceptsGzip(no), false, String(no));
  }
});

test("a large answer arrives as it was, and a small one is sent as it is", () => {
  const large = Buffer.from("d1,d2,d3;".repeat(20_000));
  const { bytes, headers } = encode(large, { "accept-encoding": "gzip" });
  assert.equal(headers["Content-Encoding"], "gzip");
  assert.ok(bytes.length < large.length / 10);
  assert.deepEqual(gunzipSync(bytes), large);
  assert.equal(encode(large, {}).bytes, large);
  const small = Buffer.from("{}");
  assert.equal(encode(small, { "accept-encoding": "gzip" }).bytes, small);
});
