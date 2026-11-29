# LOCAL TEST FIXTURE ONLY. Copies the mainnet snapshot in scripts/spike/fixtures/mainnet
# and rewrites the admin keys of pump.fun's config accounts to a local test key,
# so the review can run pump.fun's ADMIN instructions on a local validator and
# observe what they do to an existing coin. Nothing here touches any cluster.
# Usage: python3 -I make-fixtures.py <test-admin-pubkey-base58-bytes-hex> <out-dir>
import base64, json, os, shutil, sys
here = os.path.dirname(os.path.abspath(__file__))
src = os.path.join(here, "..", "spike", "fixtures", "mainnet")
admin = bytes.fromhex(sys.argv[1]); assert len(admin) == 32
out = sys.argv[2]
shutil.rmtree(out, ignore_errors=True)
os.makedirs(os.path.join(out, "accounts"))
os.symlink(os.path.abspath(os.path.join(src, "programs")), os.path.join(out, "programs"))
PATCH = {
  # pump Global: authority @9, admin_set_creator_authority @418
  "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf": [9, 418],
  # PumpSwap GlobalConfig: admin @8
  "ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw": [8],
  # pump QuoteControl: admin @8, reserves_admin @40
  "6z6GDdfb2AjR9ZhJmAUQ5cipJCVxQvLJhB2H8mCwTFBP": [8, 40],
}
for f in os.listdir(os.path.join(src, "accounts")):
    addr = f[:-5]
    raw = open(os.path.join(src, "accounts", f)).read()
    if addr in PATCH:
        j = json.loads(raw)
        d = bytearray(base64.b64decode(j["account"]["data"][0]))
        for off in PATCH[addr]:
            d[off:off+32] = admin
        j["account"]["data"][0] = base64.b64encode(bytes(d)).decode()
        raw = json.dumps(j)
        print("patched", addr, PATCH[addr], "len", len(d))
    open(os.path.join(out, "accounts", f), "w").write(raw)
