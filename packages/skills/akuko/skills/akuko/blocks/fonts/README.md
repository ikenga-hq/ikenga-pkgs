# Vendored fonts

All three families are under the SIL Open Font License 1.1. The licence text ships next to the
files (`OFL-*.txt`, copied unchanged from each package). None of them has a Reserved Font
Name. The files are the unmodified Latin and Latin-ext subset woff2 builds from Fontsource, taken from the
npm registry on 2026-11-09 with `npm pack @fontsource/<family>`.

| family | package | version | tarball sha256 | used for |
|---|---|---|---|---|
| Inter | `@fontsource/inter` | 5.3.0 | `02034af8d41dcc67ac8eab88f642e129bb8a2e8922abf30229c32725f54d8fd6` | body, labels, names |
| Newsreader | `@fontsource/newsreader` | 5.3.0 | `7f1d2c554aeecf94161c07b45dc99fcea400b2f1293605e27df5d0e64856a024` | display numbers and serif lines |
| JetBrains Mono | `@fontsource/jetbrains-mono` | 5.3.0 | `1bbea47d1387406da5b6ccc4184cc61eae6851cc0db5c1d9bbd088ea9daa0b4a` | kicker labels |

Files (sha256, then name; `engines/hyperframes/blocks.test.ts` checks these):

```
8909904ab6c872eb994093482a88a28eca2cd95912d7b6fecd72103b0dc07edc  inter-latin-400-normal.woff2
f3779f1efccc4bdcdf9c0a02ab95bf6bd092ed09c48c08cedc725889edd1d19f  inter-latin-500-normal.woff2
f9a06e79cd3a2a20951c0f0e28f66dd0e6d3fda73911d640a2125c8fcb78f21a  inter-latin-600-normal.woff2
6f56409fd3d64bb85f7d070bce20749db2d66b6d63cec586cc22d1c761be2491  inter-latin-700-normal.woff2
6744a7f509ebc6ab220a6cd4ea77e898adf014f03d88dcda5d45d8a9feefb4e9  inter-latin-ext-400-normal.woff2
2c6fbc42d315528beb06c1096df45487bf4186c4b78b8111d12c9c951f8acca2  inter-latin-ext-500-normal.woff2
e4bdf67b0cd15ca9e184509275be95db942195d3cc2b17f6a0452f2adf75d0bf  inter-latin-ext-600-normal.woff2
143f9504f1377012aa3e39c90c4354ef429cb0494b9ac0e1437f1a81e5412236  inter-latin-ext-700-normal.woff2
547ad9fdaeb0ae43487f4b8a02e47c36553c0c0cb73c8aa98f93b7b615f6b55d  inter-vietnamese-400-normal.woff2
44e36aa5a8f12130029a29bb0e6695d0262b67446ce321e878b1fb56162b5de6  inter-vietnamese-500-normal.woff2
1aeb94ae9db052a4a2fe6f3046f928cff1fdbd7abdf870a9a01c13cae6faeba5  inter-vietnamese-600-normal.woff2
5fafa3829a16d9ea5ac3a67c51e54186353122790b604a3e361f96cab188da8b  inter-vietnamese-700-normal.woff2
14425ba9c695763c1547f48a206b7aa60350a33ae23de09f0407877f3fcd89eb  jetbrains-mono-latin-400-normal.woff2
400c6bfda18d5d14acad1c15d6dcb9f8e13c015e7286317e0b9a482539bef147  jetbrains-mono-latin-600-normal.woff2
505dfba8ecbe77e82765f36d317ed7ef4ac42719dc5f4ae68d1c483fd22d0d14  jetbrains-mono-latin-ext-400-normal.woff2
90899aac1c15552c028fd205376bb537a2a5205164fe8626efabad77d7260c20  jetbrains-mono-latin-ext-600-normal.woff2
efc9e0df126ca6dd1c37a022bfe1d664d23b3fcaa32979d2028ecb4c074306c8  jetbrains-mono-vietnamese-400-normal.woff2
3591494d22e7993ea776a7f3a6442f9fefe4cc84f88c025245dcbe1f0ef743d3  jetbrains-mono-vietnamese-600-normal.woff2
e66067814f1c672d33a457e4f4d102c818b481420e2234cf685ebdbf2f443904  newsreader-latin-400-normal.woff2
05c91a26d19a61eafe7ce8e0b77eff3fd279ce994dc89f432f4cd06784935e84  newsreader-latin-600-normal.woff2
8b5c3b65cbda1d79ed371d23df3ef1fe194e590558965cf9942042441480ec61  newsreader-latin-700-normal.woff2
9d9350535facb67450976945ae249ab8ade73e4909deb3deaa756caa5e7dbb59  newsreader-latin-ext-400-normal.woff2
8ed127d0474a8dcfcadbf7b7b010739c27b66be954c7475237552826926fb394  newsreader-latin-ext-600-normal.woff2
c9186d094d5f9c2be668e7fc3e158430c08226f4cd179d05f2057539a4f3e79e  newsreader-latin-ext-700-normal.woff2
8c86fceeb18a3edd641e9102f47450eebde912a3501368671b161e82fbf26e19  newsreader-vietnamese-400-normal.woff2
16c5854df0d4380fed40c2cc30418cd5e85989e0a27c4aa87d634ec9edf3431b  newsreader-vietnamese-600-normal.woff2
71d7c0c442271119ff832e4948af25bc2bf188c847c509e8e9f6084b98a875bc  newsreader-vietnamese-700-normal.woff2
```

Notes:

- **Latin, Latin Extended and Vietnamese.** The `latin-ext` and `vietnamese` subsets (same Fontsource
  5.3.0 packages) are there for the Yoruba and Igbo dot-below letters (U+1EA0-1EF9, with the
  combining tone marks) and the other Latin letters with marks (U+0100-024F, U+1E00-1E9F). Text in other scripts (Greek, Cyrillic, Arabic, CJK...) falls back to another font,
  so preview and render may no longer match for it. Add the matching Fontsource subset before using
  other scripts. akuko warns when a lyric line has such characters.
- **Why Newsreader and not Source Serif 4.** Source Serif 4 was the first choice. Its OFL
  carries the Reserved Font Name "Source", and Fontsource's copy of its licence lacks the
  copyright line. Newsreader has neither problem.
- **HyperFrames bundles Inter and JetBrains Mono by name too.** When a composition declares
  its own `@font-face` for a family, HyperFrames 0.9.19 uses that face and fetches nothing:
  the G-01 run printed `Fonts: 5 loaded` with no Google Fonts requests. Every block declares
  every face it uses, so renders never depend on the network or on the machine's installed
  fonts.
