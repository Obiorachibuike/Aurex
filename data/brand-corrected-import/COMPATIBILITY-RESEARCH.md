# Compatibility research log — compatibleModels column

Web research (2026-12-27) behind the `compatibleDevices` values in
`data/brand-corrected-with-prices.csv` beyond the owner's own rules
(X650 green board = X626, blue board = X655; X6511 = KG5K = S17).

**Evidence bar:** only listings that sell *one* board/flex for several
models count. Rejected everywhere: "select your model" variant menus
(separate board per model), display/LCD combo lists (different part), and
single-model listings. Confidence: **High** = genuine/OEM part page or
several independent sellers agree; **Medium** = one specialist seller or
several marketplace sellers; **Medium-Low** = a single marketplace title.

43 of 764 products have compatible models filled (31 boards, 12 power
flexes). Everything else stays blank — see "Not applied" below.

## Boards (downboards)

| Group (tokens written) | Rows filled | Source | Confidence |
|---|---|---|---|
| X625, X626, X627, X650, X652, X655, X656 | X625/X650 board, X656 board | Multiple Indonesian sellers sell one flex for Hot 8 X650 / Hot 9 X655 / Hot 7 Pro X625 / Smart 3 Plus X627 / Note 7 Lite X656, one title adds X626/X652: https://www.lazada.co.id/tag/papan-cas-infinix-hot-8-ada-ic/ · https://www.tokopedia.com/find/infinix-x627 · https://www.lazada.co.id/tag/modul-infinix-hot-8/ | Medium-High |
| X6511, KG5K, S17, X6512, X665, X665B, X665C (X6511 row only; KG5K/S17 rows keep owner's trio) | X6511 board | Indonesian sellers: Smart 6 X6511 / Smart 6 HD X6512 / Hot 12i X665-X665B / Hot 20i X665C-X665D in one listing: https://www.tokopedia.com/find/flexible-konektor-infinix-smart-6 · https://www.lazada.co.id/tag/konektor-ori-infinix-smart-6/ | Medium |
| X680, X688, X688B | X680/X688 board | Patriot Jaya spec "Compatible: Hot 9 Play / Hot 10 Play / Hot 11 Play / X680 / X688" + Lazada sellers: https://www.patriotjaya.com/produk/infinix-hot-9-10-11-play-board-charger-mic/ · https://www.lazada.co.id/tag/papan-mesin-hp-infinix-hot-10-play/ | High |
| X682, X682B, X682C | X682 board | Lazada title "Infinix Hot 10 2020 X682 X682B X682C Pcb Connector": https://www.lazada.co.id/tag/papan-mesin-hp-infinix-hot-10-play/ | Medium |
| Redmi Note 10, Redmi Note 10S, Poco M5s | NOTE10, NOTE10S boards | One OEM flex, model numbers M2101K7*: https://www.gadgetparts.co.nz/xiaomi-redmi-note-10-10s-poco-m5s-compatible-charging-port-flex-with-board.html | High |
| OPPO A16/A16s/A15/A15s/A12/A1k/AX7/A7/A7x/A5s/AX5/AX5s/A3s/A3 | A12 2020, A15, A16, A1K, A3S, A5S, A7X boards | Daraz single flex listing: https://www.daraz.lk/products/new-for-oppo-a16-a16s-a15-a15s-a12-a1k-ax7-a7-a7x-a5s-ax5-ax5s-a3s-a3-charger-usb-connector-dock-charging-port-jack-board-flex-cable-i580154898-s2701247873.html | Medium |
| OPPO A57 4G/5G, A77 4G/5G, A77s 4G, A58 5G, A78 4G/5G, A60 4G, A3 Pro 5G | A57 NEW, A60 4G, A77 4G, A78 5G, A78-4G boards (A58 *4G* row excluded — listing is 5G) | NGS Malaysia single board product: https://www.ngs2u.com/products/original-charging-port-board-for-oppo-a57-4g-5g-oppo-a77-4g-5g-a77s-4g-a58-5g-a78-4g-5g-a60-4g-opp-a3-pro-5g | Medium-High |
| Vivo Y11, Y12, Y15, Y17, U10 | Y15 board | AK Info Tools supported-models list: https://akinfotools.com/product/details/vivo-y11-2020-charging-flex_1695983671 | Medium-High |
| Vivo Y21, Y21 2021, Y33s | Y33S board | AK Info Tools compatible-model spec: https://akinfotools.com/product/details/vivo-y21-2020-charging-flex | Medium |
| Vivo Y90, Y91, Y91i, Y93, Y95, V11 | Y93 board | Partsivo compatibility graph + Flipkart sellers (Y91/Y93, Y90/Y91/Y91i/Y93/Y95): https://partsivo.com/vivo/vivo-y93/connector · https://www.flipkart.com/unique4ever-flex-board-vivo-y93-charging-pcb-complete/p/itm64d75b61f5c1d | High |
| Huawei Y5 2018, Y5 Prime 2018, Honor 7S | Y5 2018 board | Genuine Huawei service pack 02351XJG: https://www.fixshop.eu/spare-parts-huawei-honor-series-huawei-honor-7s-dua-tl00-dua-l22/huawei-y5-2018-y5-prime-2018-honor-7s-charging-connector-pcb-board-02351xjg/ | High |
| Huawei Y7 2019, Y7 Prime 2019 | Y7-2019, Y7PRO 2019 boards | eBay single flex (DUB-L21/LX1/LX3): https://www.ebay.com/itm/284321741314 | Medium-High |
| KG6, KG6K | KG6, KG6K boards | eBay "For Tecno Spark 8 KG6, KG6k OEM Charging Port Board": https://www.ebay.com/itm/127246365024 | Medium |
| iPhone 8, iPhone SE 2020 | ip 8G black/white boards | iGadget: SE 2020 built on iPhone 8 chassis, same port (explicitly not 7/8 Plus): https://www.igadget.co.nz/products/iphone-8-charging-port | High |

## Power / volume flexes

| Group (tokens written) | Rows filled | Source | Confidence |
|---|---|---|---|
| Redmi 9A, 9AT, 9C, 10A, Poco C3 | RMI 9A power | RepairBase OEM flex for 9A/9AT/9C/Poco C3 https://repairbase.eu/product/power-volume-button-cable-xiaomi-redmi-9a-9at-9c/ + AK Info Tools adds 10A https://akinfotools.com/product/details/redmi-9a-on-off-volume-flex_1796110932-sjbasi | High (core) |
| X680, X688, X688B | X680 power | Tokopedia sellers: one flex for Hot 9 Play X680 / Hot 10 Play X688 / Hot 11 Play X688B: https://www.tokopedia.com/find/flexible-on-off-infinix-hot-11 | Medium-High |
| X6816, X6817 | OPPO X6817(HOT12) power | Lazada seller title Hot 12 X6817 / Hot 12 Play X6816: https://www.lazada.co.id/tag/on-off-infinix-hot-12i/ | Medium |
| Spark Go 2022, Spark 8C | KG5 power, KG6 power | Shopee sellers via BigGo: https://biggo.id/s/Techno+Spark+8C/ (note: Zeespares sells KG6 power as Spark-8-only) | Medium |
| Itel A60, Itel A60s | ITEL A60 power | Lazada sellers: https://www.lazada.co.id/tag/set-tombo-onof-volume-itel/ | Medium |
| Itel S16, P13, S13, S15, S16 Pro, S17, P36, A36, A37, A56, A58 | S16, S17, A36, A37, P36P power rows | Alibaba Guangzhou Hanhang single listing title: https://www.accio.com/plp/itel-power-flex | Medium-Low |
| X6881, Itel S25, Spark 30 Pro | X6881 power | Tokopedia seller title (Hot 50 Pro 4G / Itel S25 / Spark 30 Pro / X6881): https://www.tokopedia.com/find/fleksibel-on-off-infinix-hot-30 | Medium-Low |

## Not applied (researched, rejected)

- **Variant-menu listings** ("select model", separate board per phone):
  Samsung A10–A71 charging boards, OPPO A72–A78 / A57–A78 AliExpress
  menus, Vivo Y21–Y52s colour menus, Infinix Hot 30 / Hot 50
  (X6881/X6882/X6720/X6531) boards, Daraz Note 12 Pro (X670/X676)
  Original/Copy menus. Treating these as one interchangeable board would
  be guessing.
- **Display-combo lists** (GSM Mart "Universal Unit-Combo"): those group
  phones sharing an *LCD*, not a charging board. Not used. Note they put
  KG6K with S17/A58/X6511G while the owner supplied KG5K — whether KG5
  and KG6K downboards also interchange is unverified; staff to confirm.
- **Alibaba mega-bundle titles** (e.g. one "X626 flex" claiming X682 too;
  Hot-series power flexes spanning Hot 8–Hot 50; Spark 10 KI5/KI7/KI8 and
  Spark 20 BG7/KJ5/KJ6/KJ7 board titles): indistinguishable from variant
  menus/SEO bundles in snippets, so left blank for bench confirmation.
  The owner's X650 rule and the Indonesian Hot 8 sellers were preferred
  over Alibaba's broader X622/X682 claim for that family.
- **Single-model evidence found** (left blank): Samsung A12 board
  ("A12 only", Witrigs), Tecno Spark 7 KF6 power, Tecno Spark 8 KG6
  power (Zeespares), Infinix Hot 30/30 5G boards and power flexes, Itel
  A70 boards (model-specific guides), iPhone 7 ≠ 8 charging flexes.
- **Pop 5 LTE BD4/BD4i/BD4a board + power flex** are sold as one part,
  but this catalogue has no BD4-plain row (only BD4J), so nothing filled.
- **Redmi Note 12**: web pages list USB-C *connector* (socket-only)
  cross-compatibility, not the charging PCB board — not applied.

Blank therefore means "no reliable multi-model listing found (yet)" —
not proof a part fits only its named model. Add bench-confirmed groups
to the source CSV `compatibleDevices` column and re-run
`npm run brand-corrected:import -- --csv`.
