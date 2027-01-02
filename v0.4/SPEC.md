# RefMuse AI2D 0.4.0-preview

This local preview describes an editable image or surface in a single `.ai2d` file. No document can load a URL, executable, model, shader or texture by name. A consumer can inspect the directory before it decides to spend CPU time on reconstruction. The byte layout, algorithms and checked scalar reference functions shipped with this version define the preview.

## 1. Compatibility

The v0.3 standalone profile retains its own specification and the identifier `ai2d-lab/0.3`. Keep the original `/spec/ai2d/v0.3/SPEC.md` separate from `/spec/ai2d/v0.4/SPEC.md`. The preview makes no registration or media-type assignment claim. A v0.3-only reader can decline v0.4. The new reader does not rewrite older documents on open.

Check the eight binary signature bytes below first. If absent, test for one v0.3 JSON header terminated by LF within 65,537 bytes. Require its version, null standalone binding, unique keys, exact source and mask sizes, and complete document and base digests. A document with the binary signature must pass binary validation. Never retry malformed binary input as an image.

For v0.3, retain the original static JPEG, PNG or WebP bytes and raw or zlib ownership mask bytes. Apply EXIF before matching pixels to the mask. Limit each dimension to 8,192, total pixels to 16,777,216, encoded source to 40 MiB and document to 60 MiB. Reject high-precision raster input and animated sources. A zero-alpha pixel cannot be owned. v0.3 edits use its original embedded groups, interpolation and hashes as defined in `legacy/ai2d.py`. The original v0.3 serialization uses sorted keys, UTF-8, Python 3.12 JSON number spelling, no ASCII escaping of non-ASCII characters, no NaN and compact separators. Raster libraries can round differently. The reference Python implementation handles the complete legacy raster profile. See README for the Rust raster callback and browser requirements.

## 2. Binary directory

Use unsigned little-endian fields unless stated. Signed fields are two's complement. Positions are absolute byte offsets starting at zero. All limits below are inclusive unless an interval is written `[start,end)`. Reject unknown tags, flags, selectors, unsupported dimensions, nonzero reserved bytes, overlaps, gaps, shortened or excess data. Check all arithmetic before allocating. The maximum document length is 176,000,000 bytes.

| Offset | Size | Meaning |
| --- | ---: | --- |
| 0 | 8 | `41 49 32 44 04 0d 0a 1a` in hexadecimal |
| 8 | 4 | Exact file length |
| 12 | 4 | Directory end E, exactly `96 + 48*n + 64*k` |
| 16 | 4 | Width and height, two u16 values in 1…4096 |
| 20 | 1 | Primary type, defined below |
| 21 | 1 | Block count n, 1 without labels and 2 otherwise |
| 22 | 1 | Number k of editable labels, 0…60 |
| 23 | 9 | Zero |
| 32 | 32 | Binary SHA-256 of `file[0:32] || file[64:E]` |
| 64 | 32 | SHA-256 of decoded semantic IDs in raster order, or zeros when k is zero |
| 96 | 48n | Block descriptors |
| 96 + 48n | 64k | Label records |

Each descriptor is a four-byte ASCII tag, u32 offset, u32 length, u32 zero and 32 raw SHA-256 bytes for that exact block. Descriptors occur in storage order. The first block starts at E. If present, the second is exactly one `A2Q1` covering the same extent. The last ends at EOF. No URI, extension trailer or implicit companion is permitted.

For each label store a u8 ID, u8 byte count 1…60, two zero bytes and a 60-byte zero-padded UTF-8 field. IDs run from 1 through k in order. Allowed first characters are ASCII letters, digits, and the Unicode ranges U+3400…U+4DBF and U+4E00…U+9FFF. Following characters may also include ASCII space, period, underscore and hyphen. Compare distinct labels literally and case-sensitively. Never use labels as file names or executable content. No normalization affects identity. The dense integer ID and document digest are authoritative.

A directory peek reads at most 4,032 bytes of a v0.4 file and checks its directory digest and extents. Browser file readers may fetch that whole prefix in one I/O and discard any payload bytes beyond E. The native catalog reads exactly E bytes. The peek cannot attest to block contents. Full open also verifies each descriptor digest, all nested integrity checks and any raw owner digest. These are consistency checks. A signed catalog or independently trusted digest is needed to authenticate the origin.

## 3. Primary types and decoded bytes

Let N be width times height. All images start at the top left, X to the right and Y down. Each plane is stored in row-major order. Lists of planes below are concatenated without padding.

| Type | Profile | Block tag | Dimensions | Canonical decoded payload |
| ---: | --- | --- | --- | --- |
| 1 | PBR5-5 | PBR5 | 2048 × 2048 | Height u16, then eight u8 planes R G B Nx Ny Nz AO Roughness |
| 2 | PBR5-4 | PBR5 | 2048 × 2048 | Height u16, then five u8 planes Nx Ny Nz AO Roughness |
| 3 | HA16 | HA16 | each axis 64…4096 | Height u16, AO u16 |
| 4 | HRA6 | HRA6 | each axis 64…4096 | Height u16, AO u16 |
| 5 | HAPX | HAPX | each axis 64…4096 | Height u16, AO u16 |
| 6 | RGBA | RGBA | each axis 1…4096 | Exactly 4N bytes of interleaved, straight-alpha RGBA8 |

PBR5 blocks occupy 512…4,000,000 bytes. Aperture blocks occupy 81…136,008,272 bytes. Color samples are sRGB. Physical channels are linear data codes. Greater AO means greater visibility. Normals use tangent-space OpenGL +Y. PBR5 uses procedural reconstruction. RGBA bytes are literal. For PNG output, interleave color components, use the stated channel depth and convert 16-bit samples to PNG byte order. Never read export samples back from an 8-bit preview. Viewer lighting, zoom and tone mapping do not participate in canonical hashes.

## 4. Semantic ownership

A2Q1 is independent of physical surface tags. ID zero is protected. A document without A2Q1 is read-only. Every nonzero ID must occur at least once. Reject nonzero ownership of fully transparent pixels. Require the packet digest and the separate digest of N decoded bytes. The packet length is in `[11,2N+65536]`.

The first ten bytes are ASCII `A2Q1`, u16 width, u16 height, u8 k and u8 mode. Width, height and k must exactly match the outer directory. Mode 3 has a single extra byte containing the constant ID. Modes 0, 1 and 2 use a bounded binary arithmetic stream, minimum 15 bytes including the header and four final zero bytes. Read the stream most significant bit first.

The normative context and bit-consumption logic is `native/owner.c`, functions `symbol` and `decode`, with equivalent `rust/src/owner.rs` and `Ownership` in `web/kernels.mjs`. Start with a 30-bit inclusive interval and zero counts. For total t and ones u, assign the zero symbol the lower fraction `(2(t-u)+1)/(2t+2)` rounded down. Halve counts before incrementing when t reaches 16,382. Renormalize matching half ranges and the middle half. Decode an occupancy bit with the selected neighborhood context. A hit with k=1 gives ID 1. Otherwise predict from the four decoded neighbors and previous hit, test equality, and on a miss read a bounded binary tree for the other k−1 IDs. Reject an out-of-range ID, truncated reads or extra bytes beyond the final arithmetic padding. An ownership map with different dimensions cannot be substituted, even if its labels look identical.

## 5. Shared byte streams

The inner material and aperture profiles use independent static four-lane rANS streams. Each has 256 u16 frequencies in byte order summing to 4,096, then four u32 states initially in `[2^23,2^31)`. For output byte j choose state s at index `j mod 4`. With `q = s & 4095` choose the unique symbol whose cumulative interval contains q. Replace s by `frequency * (s >> 12) + q - cumulative`. While s is below 2^23, append one input byte as `256*s + byte`. For U output bytes, require 528…528+2U input bytes, no unread byte and all four final states equal to 2^23. Reject an overread immediately.

All reconstruction uses integer arithmetic with sufficiently wide intermediates, arithmetic signed right shifts and explicit rounding. Only 32-bit mixing products intentionally wrap. `sat` clamps to 0…255. Neighbor prediction used to unpack small grids uses zero for missing samples. Surface synthesis and the horizon kernel wrap across opposite edges.

## 6. PBR5 surface

The 512-byte header is followed by seven ordered streams. Both selectors use the same reconstruction equations. The 4-channel selector is an extension defined by this preview. Reject it if unsupported. It never describes a 1024-square surface. A generic 4-channel document opens without any color pixels. A parent asset that needs color binds a separate albedo by role, width, height, byte count and digest. The same binding rule applies to every external companion. Never treat the crease map as an editable owner plane.

| Bytes, inclusive | Contents |
| --- | --- |
| 0–7 | `PBR5`, u16 512, u16 2048 |
| 8 | Informational index only |
| 9–15 | Six grid side exponents 6…10 followed by material group count 1…3 |
| 16–47 | Seven u32 stream lengths followed by u32 expanded run byte count |
| 48–55 | u32 seed, two u16 slope gains 1…720 |
| 56–63 | Signed green gain Q6, low modes, high modes, steps, u32 block length |
| 64–105 | 21 i16 horizon coefficients with absolute sum ≤120,000 |
| 106–111 | Three i8 macro and three i8 detail gain deltas, magnitude ≤96 |
| 112–303 | Class parameters P, 12 rows × 16 classes. Row 8 unsigned, others signed |
| 304–367 | Nine u32 channel totals, nine signed i24 correction thresholds and a zero byte. Channel first, then group |
| 368–431 | Source RGB fingerprint, then SHA-256 of the N expanded physical tags before deriving edges |
| 432–461 | Two sets of 15 signed symmetric 9×9 orbit coefficients |
| 462–473 | Three signed skew terms, three each of red and blue gain, three u8 green centers |
| 474–479 | Pulse amplitude 0…32, six-tap flag 0/1, profile 1/2, normal weight 0…16, roughness radius 0/1/2/4, selector |
| 480–511 | SHA-256 of `block[0:480] || block[512:end]` |

Selector 0 belongs to type 1 and selector 4 to type 2. Byte 476 always selects the reconstruction equations independently. Unknown combinations fail. Stream indices 0…5 denote macro height, green, red-minus-green, blue-minus-green, height envelope and luminance envelope. Color differences are biased by 128. Envelopes cannot exceed 127. Each present square grid expands to `1 << (2*exponent)` bytes. Index 6 expands to 1…1,048,576 run bytes. The sum of expanded lengths including implicit 64-square grids for omitted planes cannot exceed 3,600,000 bytes.

With selector 4 only streams 0, 4 and 6 remain. Streams 1, 2, 3 and 5 have zero length, exponent 6 and zero predictor bits. Byte 56, ranges 106–111, 128–175, 304–399 and 465–473 are zero. Bytes 208–239 equal 176–207. The reader emits no albedo. Missing planes never authorize a fetch.

### Inverse stream prediction

The low six bits of byte 57 select low mode bits. Bits 6 and 7 must be zero. Bytes 58 and 59 are either both zero or a profile-2 extension with the top two bits of byte 58 equal to binary 10 and at least one low bit set. Combine its six low bits as high mode bits with byte 57. For each grid use decoded left L, up U, upper-left D, upper-right R.

| Mode | Addend, modulo 256 |
| ---: | --- |
| 0 | 0 |
| 1 | L + U − D |
| 2 | L + U − clamp(D, min(L,U), max(L,U)) |
| 3 | `(5L + 4U − 2D + R + 4) >> 3` for height, `(2L + U + R + 2) >> 2` otherwise |

For grids 0 and 1 the low and high nibbles of byte 59, respectively, give a step in 1…15 for mode 3 and zero otherwise. After the whole index grid is decoded, multiply by its active step and reject any overflow above 255. Other grids use step 1.

Physical tags are runs in each row. Read minimal one- or two-byte unsigned little-endian base-128 integers `((length-1)<<3)|tag`. Runs cover exactly 2,048 samples per row. Adjacent runs in the same row must differ. The low two bits are the material group numbered from zero, bit 2 is a crease flag. If any of four axis neighbors has a different group, add bit 3 to form the parameter class. Class boundaries never interpolate IDs.

### Deterministic reconstruction

The scalar `Mosaic` functions in `web/kernels.mjs` and `rust/src/m5.rs` specify all branches, including saturation and profile-1 behavior. `native/flora.c` function `scratch_size` specifies coefficient validity. Validate before reconstruction. Color sums are each at most 255N and correction magnitudes at most N. Profile 1 has no gain deltas, normal weight or curvature radius. The three skew and six color gain terms at byte 462 have magnitude ≤64. For each active class the pairs (P4,P5) and (P6,P7) are nonnegative with sums in 1…63 and `P4*P7 == P5*P6`. Inactive pairs are zero. Limit absolute P9, P10 and P11 to 70, 96 and 28 respectively. P10 is zero in profile 1 or inactive classes.

1. Sample the six grids at texel centers, horizontal then vertical, with per-pass rounding. For the first two 1024-square grids the six-tap flag selects the kernel `[4,-17,114,35,-9,1]` on odd positions, mirrored on even ones, adding 64 before shifting by 7 and saturating each pass.
2. For raster index i mix seed+i with xor-shift 16, multiply by `0x7feb352d`, xor-shift 15, multiply by `0x846ca68b` and xor-shift 16. Shifts in the mixer are unsigned. Sum the four bytes, subtract 510, then add `(((lowByte>=238 ? 208 : 0)-15)*pulse+16)>>5`.
3. Sum taps over the 15 ordered orbits `(max(abs(dx),abs(dy)),min(abs(dx),abs(dy)))` of a 9-square kernel. For each coefficient row compute `clip((sum+64)>>7)` with clip to ±510. Apply `clip(q+(((abs(q)-44)*skew+32)>>6))` to produce m and f. The first skew is P11, the second is per group. Height and color share the fields `ch=P4*m+P5*f` and `cy=P6*m+P7*f`.
4. Compute `v=clamp((H0+P0)*16+((ch*Vh+128)>>8),0,4095)` and output `H16=v<<4`. This is 12-bit procedural height in a 16-bit plane, with no implied physical scale. Apply `surface` and `rgb` to the green anchor, chroma offsets and color envelope. Each correction changes a saturated code by at most one. Require all nine final group color totals to match the header for selector 0. The source fingerprint is informational because the source is absent.
5. Derive normals from H16 with left minus right and down minus up gradients, the declared smoothing weight and slope gains. Use the integer normalization table of `respond`. Use the six-radius horizon below on v for visibility. Roughness is derived from P8, P9 and P10 and local height differences, never from edited color. These are reconstructed channels. They do not carry phase-aligned copies of the original grain.

## 7. Height and aperture

The outer HA16, HRA6 and HAPX tags each enclose one `ha_map_v1` map. The first 80 bytes are `41 32 48 41 01 0d 0a 1a`, u32 UTF-8 JSON length J (1…8192), u32 compressed payload length B (1…136,000,000), SHA-256 of the JSON bytes and SHA-256 of the payload. The JSON and then the payload immediately follow. The block length is exactly 80+J+B.

Require a single JSON object with no duplicate or additional members. Integer fields use integer syntax. The following table names all 18 members.

| Fields | Values |
| --- | --- |
| `schema`, `kernel`, `encoding` | `ha_map_v1`, `h6q14`, `ans12x4` |
| `profile`, `res_bits` | HA16 and 4, HRA and 6, or APX and the AO bit depth, respectively |
| `w`, `h` | Exactly the outer dimensions |
| `seam`, `units` | `repeat` and `m` |
| `scale_m`, `offset_m` | Both null for unknown scale, or finite numbers with 0 < scale ≤100 and −100 ≤ offset ≤100 |
| `h_bits`, `ao_bits` | Independently 8 or 16. HA16 requires 8-bit source height |
| `height_sha256`, `ao_sha256` | Lowercase SHA-256 hex of each reconstructed row-major u16 little-endian plane |
| `weights` | 21 signed 16-bit integers, absolute sum ≤120,000 |
| `lut` | Empty for APX. Otherwise 1…2^res_bits strictly increasing signed integers, including zero, each with absolute value ≤2^ao_bits−1 |
| `planes` | Two arrays in order, height then residual. Each holds a predictor index followed by one length for each byte stream, least significant first |

All lengths must sum to B. Each stream returns N bytes. Reassemble low and high bytes before inverting a predictor. Reject any sample exceeding its stated bit depth. Predictor 0 stores literal codes. Predictors 1…5 respectively use `L+U-D`, `L+U-clamp(D,min(L,U),max(L,U))`, U, L and `(L+U+1)>>1`. Add the signed value `unfold(t)=(t>>1) XOR -(t&1)` and reduce modulo `2^depth`. The plane bit depths are h_bits and res_bits.

Use `v=(height<<4)>>(h_bits-8)`. For a material use the v defined in section 6. Start a feature vector with `4096,v,(v*v)>>12`. At each radius 1, 2, 4, 8, 16, 32 take the four axial neighbors minus v. Append the sum, sum of positive parts, and maximum of zero and the four differences. Let `P=sat((8192+dot(weights,features))>>14)`. Multiply P by 257 for 16-bit AO. APX reconstructs `(P+unfold(code)) mod (2^ao_bits)`. HA16 and HRA6 require a valid table index and use `clamp(P+lut[code],0,2^ao_bits−1)`. Verify both decoded digests.

All three retain height codes exactly. The compact variants can change AO. An 8-bit sample in a u16 output word is still 0…255. Do not shift it before hashing. A calibrated height in meters equals `offset_m + scale_m * height/(2^h_bits-1)`. If calibration is absent, do not guess units. Visibility is not displacement. This surface representation does not define large-scale geometry occlusion.

## 8. Reversible edits

For v0.4 let H be lowercase SHA-256 hex, J compact UTF-8 JSON with lexicographically sorted ASCII keys, no extra spaces, no floats and no escaped strings. `base=H(entire original document)` and `revision=H(J([base,groups]))`. The initial groups array is empty. Keep the document immutable. Sidecars contain exactly `base`, `format` equal to `ai2d-edits/0.4`, `groups` and `revision`. Emit a final LF after the canonical object. Accept only a matching base and revision, then validate and replay every group in order.

A patch contains exactly `revision` for the current state and `edits` with one new group. A group contains 1…k operations with distinct nonzero IDs. Each operation has exactly `amount` (integer 1…100), `id`, `op` and `value`. Unknown operations and fields fail. The canonical groups must fit in 262,144 bytes and at most 48 groups. External patches are limited to 16,384 bytes and logs to 270,000 bytes. External edit JSON is ASCII without escapes, duplicate keys or signed numeric fields.

| Operation | Applicable profiles | Value |
| --- | --- | --- |
| `tint` | RGBA, PBR5-5 | Six uppercase hexadecimal RGB digits |
| `roughness` | PBR5-5, PBR5-4 | u8 |
| `ao` | PBR5-5, PBR5-4, HA16, HRA6, HAPX | Unsigned code at the document's AO precision |

Only change samples whose semantic ID matches the operation. For each selected code compute `floor((old*(100-amount) + target*amount + 50)/100)`. Never change alpha, geometry, heights, normals, labels, ownership or unselected channels. No operation reruns synthesis. Reject an entire group when it makes no change or any operation fails. Validate before publishing state. Undo removes one complete group and replays the rest from the original bytes. Reject undo at the base. Never apply v0.4 groups to the v0.3 color model.

## 9. Conformance and safety

Conformance is measured on decoded canonical bytes and the separate semantic ownership plane. PNG container compression and rendered previews need not be byte-identical. For material reconstruction use the integer reference functions in `web/kernels.mjs` and the cross-checks in `tests/run.py`. `tests/exchange.py` compares region edits, untouched channels, canonical logs and undo. Selector 4 is scoped to this preview. A parent reader without this extension must decline it.

Validate input lengths before slicing, use bounded entropy decoders, cap frame allocations and bound CPU spent on long histories. Native kernels assume their checked host has supplied separate buffers of the correct size. Treat the reader package and dependencies as trusted code and the document as data. Use fresh output directories. Never treat a valid digest as publisher authorization or as permission to access external resources.

