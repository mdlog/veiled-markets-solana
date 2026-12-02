# Posisi terkuat Veiled Markets — Solana "Perps and Prediction Markets"

Disusun 2 Des 2026 dari tiga riset di `docs/solana/research/` (01 juri & penyelenggara, 02 bukti masalah & pesaing,
03 kelayakan & kepatuhan) dan spike yang sudah dijalankan ulang (`spikes/solana-zk/`). Rules: `RULES_2026-12-02.md`.

## Ringkasan keputusan

**Posisi yang dipilih: "Veiled — posisi privat di pasar prediksi publik Solana."**
Veiled tidak lagi menjadi venue dengan likuiditasnya sendiri. Veiled menjadi **akun privat** yang dipakai untuk
membeli dan menjual outcome token di pasar pm-AMM mana pun di Solana. Pasar, harga, pool, volume, dan resolusi tetap
publik. Yang tersembunyi hanya *wallet mana memegang posisi apa*. Uang hanya bisa kembali ke wallet asal setor.

> Public markets. Private positions. Your money only ever returns to the wallet it came from.

Kalimat Solana Foundation sendiri (posting Privacy Rings, 10 Nov 2026, lihat riset 01): traders should *"keep their
positions private while settling against the same public liquidity"* — itu persis produk ini.

## Kenapa posisi ini, bukan Veiled versi NEAR yang diport apa adanya

| Fakta | Sumber | Akibat |
|---|---|---|
| 36 dari 47 repo peserta memakai pm-AMM; pasar Ya/Tidak (~15), ronde 5–15 menit (~7), parlay, resolver AI sudah ramai | riset 02 §3 | Fitur pasar Veiled tidak unik. **Hanya lapisan privasinya yang unik**; tidak ada satu pun entri yang memakai privasi. |
| Produk privasi yang menumpang likuiditas yang sudah ada bertahan (Railgun, OffMarket, Paradex); venue privat berdiri sendiri mati (Renegade, Penumbra, Darklake) | riset 02 §2 | Jangan jadi venue sendiri. Bungkus likuiditas publik. |
| pm-AMM hidup di devnet **dan** mainnet dengan program ID sama; YES/NO adalah token SPL; `ix.*` tersedia untuk CPI | dicek 2 Des via RPC + llms.txt | Pool Veiled bisa memegang outcome token atas nama note. Tidak perlu memport AMM, pasar, dan resolusi (komponen KUNING di riset 03). |
| Pembuat pasar pm-AMM me-resolve pasarnya dan menerima separuh dari fee 2% | llms.txt pm-AMM | Veiled bisa membuat pasar terkurasi sendiri (resolver AI + voting tetap terpakai) dan mendapat 1% volume untuk membiayai relayer. |
| Bukti dari sirkuit NEAR terverifikasi **tanpa diubah** di program Solana: 113k CU; Poseidon sama dengan circomlib; tx 1.013 B dengan ALT | spike, dijalankan ulang 2 Des | Inti privasi Veiled bisa dipakai ulang. Risiko teknis utama sudah gugur. |
| Solflare (juri) meluncurkan Private Mode 15 Nov, tapi saldo privat **tidak bisa dipakai di dApp mana pun** | riset 02, Solana Compass 15 Nov | Veiled mengisi celah juri itu sendiri: "Private Mode menyembunyikan saldo; Veiled menyembunyikan posisi." |
| Privacy Cash (pool privat Solana) menghentikan deposit 4 Nov setelah dana hack Binance masuk; insider trading di prediction market jadi tema penegakan 2026 | riset 01 & 03 | Kepatuhan harus menjadi bagian struktur produk, bukan catatan kaki. |

## Slate posisi yang dibandingkan

Skor 1–5 terhadap rubrik resmi (user & masalah nyata · demo end-to-end · alasan di Solana · kualitas eksekusi), plus
kebaruan di lapangan dan kecocokan juri. Risiko = seberapa mungkin gagal dibangun sampai siap produksi.

| # | Posisi | User & masalah | Demo E2E | Alasan Solana | Eksekusi | Kebaruan | Juri | Risiko | Catatan |
|---|---|---|---|---|---|---|---|---|---|
| **A** | **Akun privat untuk pasar pm-AMM (dipilih)** | 4 | 5 | 5 | 4 | 5 | 5 | Sedang | Menumpang likuiditas nyata, mengisi celah Solflare, memakai kalimat SF, ikut bounty pm-AMM |
| B | Port Veiled NEAR apa adanya (venue sendiri) | 3 | 5 | 3 | 4 | 2 | 3 | Sedang | Fitur pasar ramai; masalah "ruang kosong" likuiditas; tidak ada yang baru selain privasi |
| C | Margin perps privat ("sembunyikan harga likuidasi") | 5 | 2 | 4 | 2 | 4 | 4 | Tinggi | Masalah paling dikenal (CZ, James Wynn), tapi butuh mesin perps/likuidasi atau hook Phoenix yang belum ada → **roadmap v2 dari A** |
| D | Akun anti copy-trading per posisi | 3 | 4 | 3 | 4 | 3 | 3 | Rendah | Lapisan tipis; privasi lebih lemah; brief event justru memuji copy trading |

A menang karena satu-satunya opsi yang sekaligus (1) memakai aset paling kuat Veiled — pool ZK yang sudah terbukti di
Solana, (2) membuang bagian yang sudah ramai, (3) punya likuiditas nyata sejak hari pertama, dan (4) berbicara
langsung ke tiga juri: Solflare (celah Private Mode), Solana Foundation (tesis "public liquidity, private
positions"), World (buku tetap publik: "No hidden books" tidak dilanggar), Phoenix (akun yang sama → perps di v2).

## Produk v1 (siap produksi; demo di devnet)

**User:** trader prediction market yang wallet-nya sudah dikenal sehingga setiap posisinya disalin atau dilawan, dan
orang yang posisinya bisa jadi berita atau sasaran hanya karena wallet-nya publik. Bukan alat untuk menyembunyikan
pelaku dari penegak hukum — lihat kepatuhan.

**Alur:**
1. **Setor** USDC dari wallet (Solflare/Phantom) ke pool Veiled — publik, disaring (Range risk API), ada batas.
2. **Jual-beli privat** di pasar pm-AMM mana pun: browser membuat bukti, relayer mengirim, program Veiled memverifikasi
   lalu CPI ke `swap` pm-AMM dari PDA pool. Outcome token disimpan pool; posisi user = note terenkripsi.
3. **Klaim** hasil pasar yang selesai lewat CPI `claimWinnings`, dikreditkan ke note.
4. **Tarik** hanya ke wallet asal (note terikat asal / B1), disaring. Opsi: langsung ke saldo Privacy Rings, yang
   menurut laporan ditampilkan Solflare Private Mode (stretch).

**Pasar:** semua pasar pm-AMM publik (milik siapa pun), ditambah pasar terkurasi Veiled (Veiled sebagai authority,
sumber resolusi tertulis, resolver AI + voting ber-jaminan dari versi NEAR, fee creator 1% membiayai relayer).

**Kepatuhan (bagian dari v1, bukan roadmap):** setoran dan penarikan disaring; batas per setoran/wallet/TVL;
setoran bisa dihentikan multisig tetapi penarikan tidak pernah dibekukan; note terikat wallet asal sehingga pool
tidak bisa memindahkan uang antar orang; pengungkapan selektif per note dan riwayat penuh di tangan user (viewing key);
tabel model kepercayaan terbuka (apa yang dilihat relayer, siapa bisa pause, status setup ZK, status audit).

**Momen wow (≤10 detik):** panel **Radar** membaca semua posisi pm-AMM publik per wallet (mainnet, baca-saja) dan
menunjukkan "ini yang bisa dilihat siapa pun tentang wallet Anda". Lalu satu klik beli lewat Veiled: transaksinya
muncul atas nama pool, wallet user tidak ada di mana pun. Tantangan ke juri: "temukan wallet yang membeli ini."

**Alasan di Solana:** likuiditasnya ada di sini (pm-AMM mainnet, World di Phantom); verifikasi ZK murah lewat syscall
alt_bn128/Poseidon (≈113k CU), jadi relayer sanggup membayar setiap transaksi; v1 tx/ALT memuat bukti + memo; tumpukan
privasi Solana sendiri (Privacy Rings, Solflare Private Mode) menjadi rel keluar.

**Dibuang dari v1:** ronde Turbo dan parlay (ramai), multi-token (USDC saja), governance penuh (diganti multisig).

## Bounty yang diikuti (maks 3 track per submisi)

1. **Spark — Best use of the pm-AMM**: pm-AMM adalah mesin likuiditas inti, bukan fitur sampingan. Catatan: bobot
   terbesarnya traksi on-chain nyata; kita hanya memakai devnet (batas hukum Indonesia), jadi nilai traksi terbatas.
2. **Helius — Free RPC**: klaim RPC 1 bulan; Helius juga pembuat Privacy Rings (rel keluar).
3. Slot ketiga: OrbitFlare tidak berupa track yang dinilai; tetap kosong kecuali muncul bounty baru.

## Risiko terbuka dan cara menutupnya

| Risiko | Penutup |
|---|---|
| CPI pm-AMM + verifikasi + insert tree dalam satu tx belum diukur | Spike berikutnya: program uji yang verify + CPI `swap` di localnet dengan program pm-AMM dari devnet (`solana program dump`) |
| Anonymity set kecil di awal; ukuran dan waktu trade pool publik | Jujur di halaman model kepercayaan; batch relayer + jeda acak; saran "setor dulu, trade nanti" |
| Setup ZK satu kontributor; program belum diaudit | Seremoni multi-pihak untuk sirkuit v2 sebelum demo final; audit internal + threat model; mainnet ditahan sampai audit |
| Ketergantungan pada program pm-AMM (upgradeable milik pihak lain) | Adapter terisolasi; pause per pasar; dicatat di model kepercayaan |
| Kesan "judi privat" / insider | Bahasa produk: privasi dari publik, bukan dari hukum; penyaringan + batas + pengungkapan selektif ditampilkan di UI |
| Batas hukum user (Indonesia) | Hanya devnet + mUSDC; tidak ada uang nyata; desain siap mainnet tanpa diaktifkan |

## Langkah berikutnya

1. Spike CPI pm-AMM (verify + swap + insert dalam satu tx, ukur CU dan akun).
2. PRD + arsitektur v1 (program, sirkuit v2 dengan B1, relayer, indexer, frontend, ops).
3. Arah desain UI produksi.
4. Build; pecah per komponen.
5. Paket submisi: demo live, video pitch ≤3 menit, video teknis ≤5 menit, "apa yang baru selama hackathon" terhadap
   tag `pre-solana-hackathon`.
