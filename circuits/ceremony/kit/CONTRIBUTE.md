# Veiled Markets — ceremony contribution (≈ 5 minutes)

Thank you for helping. The proving key of Veiled's zero-knowledge circuit is secure as long as **at least one**
contributor used real randomness and threw it away. Your part takes under a minute of computing.

**Bahasa Indonesia:** terima kasih sudah membantu. Kunci bukti ZK Veiled aman selama **minimal satu** kontributor
memakai keacakan sungguhan lalu membuangnya. Komputasi bagian Anda kurang dari satu menit.

## You need / Yang dibutuhkan
- Node.js 20 or newer (`node -v`).
- This kit, plus two files from the coordinator: `transcript.json` and the latest `spend_v2_000N.zkey` (≈ 8.7 MB).

## Steps / Langkah
```sh
tar xzf veiled-ceremony-kit.tgz && cd veiled-ceremony-kit
npm ci --ignore-scripts
mkdir work && cp ~/Downloads/transcript.json ~/Downloads/spend_v2_000*.zkey work/
node ceremony/ceremony.mjs contribute --dir work --name "<your public name / nama publik Anda>"
```
When asked, type a long line of random text (mash the keyboard) and press Enter. It is mixed with 128 bytes of
your computer's randomness and is never saved. / Saat diminta, ketik teks acak yang panjang lalu Enter. Teks itu
dicampur dengan 128 byte keacakan komputer Anda dan tidak pernah disimpan.

## Send back / Kirim kembali
- `work/spend_v2_000{N+1}.zkey` (the new, higher number / nomor yang baru)
- `work/transcript.json`
- `work/attestation_000{N+1}.txt` — optional: post it publicly (X, GitHub gist) so anyone can match your
  contribution hash in the final transcript. / opsional: unggah publik agar hash kontribusi Anda bisa dicocokkan.

Then delete the `work/` folder. / Lalu hapus folder `work/`.

The tool refuses a zkey whose hash does not match the transcript, so a tampered file cannot be slipped in.
