# Satranç Koçu

Tarayıcıda çalışan Türkçe satranç analiz koçu. Sunucu ve API anahtarı gerekmez.

## Yayınlama
1. GitHub'da yeni bir depo aç ve bu klasördeki her şeyi (engine ve vendor klasörleriyle) yükle.
2. Render'da **New > Static Site** seç, depoyu bağla.
3. Build Command: boş. Publish Directory: `.`

## Bilgisayarda deneme
`python3 -m http.server` çalıştırıp http://localhost:8000 adresini aç.
(index.html dosyasına çift tıklamak çalışmaz.)

## Kullanılanlar
Stockfish.js (GPL-3.0, https://github.com/nmrugg/stockfish.js), chess.js (BSD-2-Clause),
lichess-org/chess-openings (CC0), python-chess taş çizimleri. Proje GPL-3.0 ile dağıtılır.
