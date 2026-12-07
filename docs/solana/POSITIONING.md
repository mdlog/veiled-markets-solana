# Posisi terkuat Veiled Markets — Solana "Perps and Prediction Markets"

Disusun 2 Des 2026 dari tiga riset di `docs/solana/research/` (01 juri & penyelenggara, 02 bukti masalah & pesaing,
03 kelayakan & kepatuhan) dan spike yang sudah dijalankan ulang (`spikes/solana-zk/`). Rules: `RULES_2026-12-02.md`.

> **Pembaruan 7 Des 2026.** Pada 3 Des tim mengubah posisi: app tidak lagi mencantumkan pasar pm-AMM, dan entri
> hackathon memakai venue Veiled sendiri (`veiled_venue`) dengan pembeda **resolusi yang bisa dicek**. Integrasi
> pm-AMM (lima CPI) tetap ada di program, dan saham pm-AMM yang sudah dipegang tetap bisa dijual dan di-redeem
> (README, "Why the pm-AMM, and why the app sunset it"). Analisis 2 Des di bawah dibiarkan sebagai catatan
> keputusan; setiap kalimat tentang produk yang sudah tidak benar diberi tanda **[7 Des]**. Status fitur terkini ada
> di satu tempat: README, "What works today".

## Ringkasan keputusan

**Posisi yang dipilih: "Veiled — posisi privat di pasar prediksi publik Solana."**
Veiled tidak lagi menjadi venue dengan likuiditasnya sendiri. Veiled menjadi **akun privat** yang dipakai untuk
membeli dan menjual outcome token di pasar pm-AMM mana pun di Solana. Pasar, harga, pool, volume, dan resolusi tetap
publik. Yang tersembunyi hanya *wallet mana memegang posisi apa*. Uang hanya bisa kembali ke wallet asal setor.

**[7 Des] Posisi yang berlaku sejak 3 Des: "Veiled — pasar prediksi privat di Solana, dengan resolusi yang bisa
dicek."** Veiled kini **venue dengan pasar dan likuiditasnya sendiri**: pasar Ya/Tidak dari peristiwa nyata,
peluncuran yang didanai crowd, ronde turbo 5 menit, dan multi (parlay), semuanya lewat akun privat yang sama. Aturan tiap
pasar di-hash on-chain, review AI dan standar pasar menyaring pasar baru, pot bukti membayar agen untuk fakta, AI
memberi satu vote ber-jaminan dengan receipt publik, dan tiap pasar menunjukkan bagaimana ia diputuskan. Harga,
volume, setiap trade, dan resolusi tetap publik; yang tersembunyi tetap *wallet mana memegang posisi apa*. Uang tetap
hanya bisa kembali ke wallet asal setor.

> Public markets. Private positions. Your money only ever returns to the wallet it came from.

Kalimat Solana Foundation sendiri (posting Privacy Rings, 10 Nov 2026, lihat riset 01): traders should *"keep their
positions private while settling against the same public liquidity"* — itu persis produk ini. **[7 Des]** Sejak 3 Des
posisi diselesaikan di likuiditas venue Veiled sendiri, bukan di likuiditas publik pm-AMM: kalimat itu masih cocok
untuk "positions private", tidak lagi untuk "the same public liquidity".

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

**[7 Des]** Kesimpulan "jangan jadi venue sendiri" dibalik pada 3 Des. Di pm-AMM, authority tiap pasar yang
me-resolve-nya (admin Veiled untuk pasar terkurasi, pembuatnya untuk pasar eksternal), jadi Veiled bisa memeriksa
resolver tetapi tidak bisa membuat keputusannya bisa dicek. Di venue sendiri bisa. Risiko yang dicatat riset 02
tetap ada: pasar venue masih tipis, dan hampir semua aktivitasnya pengujian tim sendiri.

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

**[7 Des]** Pada 3 Des tim memilih arah B (venue sendiri), dengan pembeda yang tidak ada di slate ini: resolusi yang
bisa dicek dan pot bukti yang membayar agen. Fitur pasar yang dulu dinilai "ramai" (Ya/Tidak, turbo, parlay, resolver
AI) kini ada di venue, karena aturan dan resolusinya milik Veiled sendiri.

## Produk v1 (siap produksi; demo di devnet)

**User:** trader prediction market yang wallet-nya sudah dikenal sehingga setiap posisinya disalin atau dilawan, dan
orang yang posisinya bisa jadi berita atau sasaran hanya karena wallet-nya publik. Bukan alat untuk menyembunyikan
pelaku dari penegak hukum — lihat kepatuhan.

**Alur:**
1. **Setor** USDC dari wallet (Solflare/Phantom) ke pool Veiled — publik, disaring (Range risk API), ada batas.
2. **Jual-beli privat** di pasar pm-AMM mana pun: browser membuat bukti, relayer mengirim, program Veiled memverifikasi
   lalu CPI ke `swap` pm-AMM dari PDA pool. Outcome token disimpan pool; posisi user = note terenkripsi.
   **[7 Des]** Sejak 3 Des jual-beli privat terjadi di pasar venue Veiled: `veiled` memverifikasi bukti lalu CPI ke
   `veiled_venue` dari PDA pool, dan posisi user tetap note terenkripsi. Pembelian pm-AMM baru dihentikan.
3. **Klaim** hasil pasar yang selesai lewat CPI `claimWinnings`, dikreditkan ke note. **[7 Des]** Kini klaim pasar
   venue (MKT_REDEEM, atau MKT_REFUND bila pasar dibatalkan); `claim_winnings` tinggal untuk saham pm-AMM lama.
4. **Tarik** hanya ke wallet asal (note terikat asal / B1), disaring. Opsi: langsung ke saldo Privacy Rings, yang
   menurut laporan ditampilkan Solflare Private Mode (stretch). **[7 Des]** Jalur keluar ke Privacy Rings belum
   dibangun (roadmap).

**Pasar:** semua pasar pm-AMM publik (milik siapa pun), ditambah pasar terkurasi Veiled (Veiled sebagai authority,
sumber resolusi tertulis, resolver AI + voting ber-jaminan dari versi NEAR, fee creator 1% membiayai relayer).
**[7 Des]** Pasar pm-AMM tidak dicantumkan lagi sejak 3 Des. Yang ada sekarang, semuanya di `veiled_venue`:
- pasar Ya/Tidak dari peristiwa nyata, yang lolos review AI (lima skor, semua ≥ 7) dan tujuh standar pasar; 14 yang
  pertama dibuka pada perkiraan AI, masing-masing dengan pot bukti;
- peluncuran yang didanai crowd: janji (pledge) privat Ya/Tidak, lalu pasar dibuka pada peluang hasil janji;
- ronde turbo 5 menit pada SOL, BTC, ETH dan LINK, dihargai dari Chainlink Data Feeds sejak 6 Des;
- multi (parlay) 2–4 kaki melawan pool house.

Resolusinya: vote ber-jaminan, satu dispute, lalu komite. AI memberi satu vote ber-jaminan dengan receipt publik;
pasar butuh tiga voter. Di devnet, kunci komite, kunci juri AI, dan tiga kunci voter tim dipegang tim; kunci tim
hanya ikut vote bila bacaan kedua (model yang sama) setuju dengan AI pada keyakinan ≥ 0,9.

**Kepatuhan (bagian dari v1, bukan roadmap):** setoran dan penarikan disaring; batas per setoran/wallet/TVL;
setoran bisa dihentikan multisig tetapi penarikan tidak pernah dibekukan; note terikat wallet asal sehingga pool
tidak bisa memindahkan uang antar orang; pengungkapan selektif per note dan riwayat penuh di tangan user (viewing key);
tabel model kepercayaan terbuka (apa yang dilihat relayer, siapa bisa pause, status setup ZK, status audit).
**[7 Des]** Di devnet yang bisa menghentikan setoran adalah guardian dan admin, masing-masing satu kunci, bukan
multisig; multisig adalah syarat sebelum mainnet. Penarikan tetap tidak bisa di-pause.

**Momen wow (≤10 detik):** panel **Radar** membaca semua posisi pm-AMM publik per wallet (mainnet, baca-saja) dan
menunjukkan "ini yang bisa dilihat siapa pun tentang wallet Anda". Lalu satu klik beli lewat Veiled: transaksinya
muncul atas nama pool, wallet user tidak ada di mana pun. Tantangan ke juri: "temukan wallet yang membeli ini."
**[7 Des]** Radar disembunyikan sejak 3 Des (hanya ada di build `VITE_FEATURES=pmamm`). Momen pembuka sekarang
adalah tab **Settlement report** sebuah pasar yang sudah selesai: setiap langkah, dari aturan yang terkunci sampai
penyelesaian, dengan transaksinya (`submission/PITCH_VIDEO.md`, shot 1). Beli privat dengan relayer sebagai satu-satunya
penanda tangan tetap ditunjukkan.

**Alasan di Solana:** likuiditasnya ada di sini (pm-AMM mainnet, World di Phantom); verifikasi ZK murah lewat syscall
alt_bn128/Poseidon (≈113k CU), jadi relayer sanggup membayar setiap transaksi; v1 tx/ALT memuat bukti + memo; tumpukan
privasi Solana sendiri (Privacy Rings, Solflare Private Mode) menjadi rel keluar.
**[7 Des]** Likuiditas pm-AMM bukan lagi alasannya. Yang berlaku: verifikasi Groth16 sekitar 100k CU, satu transaksi
per aksi privat di bawah batas 1.232 byte, dan turbo membaca akun harga Chainlink (atau Pyth) di dalam program, jadi
operator tidak pernah memasok harga (README, "Why Solana"). Privacy Rings sebagai rel keluar belum dibangun.

**Dibuang dari v1:** ronde Turbo dan parlay (ramai), multi-token (USDC saja), governance penuh (diganti multisig).
**[7 Des]** Turbo dan multi (parlay) kini ada di venue. Yang tetap di luar v1: multi-token (USDC saja) dan perps. Halaman
Govern disembunyikan di build rilis; komite tetap berjalan, dan admin masih satu kunci di devnet.

## Bounty yang diikuti (maks 3 track per submisi)

**[7 Des] Tidak ada bounty track yang diikuti** (keputusan tim 3 Des; `submission/FORM.md`, Step 4). Spark tidak
diikuti karena pm-AMM bukan lagi bagian inti produk. Helius dan OrbitFlare ternyata perk RPC gratis, bukan track yang
dinilai; layanan devnet tetap membaca chain lewat RPC Helius. Rencana 2 Des di bawah sudah diganti:

1. **Spark — Best use of the pm-AMM**: pm-AMM adalah mesin likuiditas inti, bukan fitur sampingan. Catatan: bobot
   terbesarnya traksi on-chain nyata; kita hanya memakai devnet (batas hukum Indonesia), jadi nilai traksi terbatas.
2. **Helius — Free RPC**: klaim RPC 1 bulan; Helius juga pembuat Privacy Rings (rel keluar).
3. Slot ketiga: OrbitFlare tidak berupa track yang dinilai; tetap kosong kecuali muncul bounty baru.

## Risiko terbuka dan cara menutupnya

| Risiko | Penutup |
|---|---|
| CPI pm-AMM + verifikasi + insert tree dalam satu tx belum diukur | Spike berikutnya: program uji yang verify + CPI `swap` di localnet dengan program pm-AMM dari devnet (`solana program dump`). **[7 Des]** Sudah diukur: BUY pm-AMM 405.524 CU tipikal di LiteSVM, 958 B (README, "Why Solana") |
| Anonymity set kecil di awal; ukuran dan waktu trade pool publik | Jujur di halaman model kepercayaan; batch relayer + jeda acak; saran "setor dulu, trade nanti". **[7 Des]** Batch dan jeda acak belum dibangun |
| Setup ZK satu kontributor; program belum diaudit | Seremoni multi-pihak untuk sirkuit v2 sebelum demo final; audit internal + threat model; mainnet ditahan sampai audit. **[7 Des]** Seremoni yang dijalankan 2 Des tetap satu pihak (3 kontribusi oleh pemilik proyek + beacon mainnet); review internal `veiled` dengan PoC per temuan sudah ada; seremoni multi-pihak dan audit eksternal tetap syarat sebelum mainnet |
| Ketergantungan pada program pm-AMM (upgradeable milik pihak lain) | Adapter terisolasi; pause per pasar; dicatat di model kepercayaan. **[7 Des]** Sejak 3 Des hanya saham pm-AMM lama (SELL, REDEEM) yang bergantung padanya |
| **[7 Des]** Kunci yang dipegang tim di devnet: admin dan upgrade authority (satu kunci), komite (3 kunci), juri dan voter AI, tiga voter tim | Diungkap di README ("Known limits") dan halaman Trust; roadmap no. 1: resolusi tanpa kunci kami (operator AI, voter, dan anggota komite independen); multisig sebelum mainnet |
| Kesan "judi privat" / insider | Bahasa produk: privasi dari publik, bukan dari hukum; penyaringan + batas + pengungkapan selektif ditampilkan di UI |
| Batas hukum user (Indonesia) | Hanya devnet + mUSDC; tidak ada uang nyata; desain siap mainnet tanpa diaktifkan |

## Langkah berikutnya

1. Spike CPI pm-AMM (verify + swap + insert dalam satu tx, ukur CU dan akun).
2. PRD + arsitektur v1 (program, sirkuit v2 dengan B1, relayer, indexer, frontend, ops).
3. Arah desain UI produksi.
4. Build; pecah per komponen.
5. Paket submisi: demo live, video pitch ≤3 menit, video teknis ≤5 menit, "apa yang baru selama hackathon" terhadap
   tag `pre-solana-hackathon`.

**[7 Des]** Langkah 1–4 selesai; UI produksinya adalah frontend NEAR yang diport ke Solana. Langkah 5 berjalan: demo live di https://veiledmarkets.xyz (devnet), "apa yang baru"
di README, teks formulir dan naskah kedua video di `docs/solana/submission/`; videonya belum direkam.
