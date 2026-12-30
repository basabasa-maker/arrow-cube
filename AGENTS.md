# AIで作業する人へ

作業の前に README.md を読むこと。「守ること」と「出す前に必ずすること」は必須。

- 原本はGitHubの `main`。古い手元のコピーで作業せず、始めに `git pull` する
- 盤面(`levels/`)は手で書き換えず、`tools/build-levels.mjs` で作る
- 直したら画面で動きを確かめ、`node tools/check.mjs` を合格させてから出す
- 公開ページの `js/version.js` が新しい版になったのを見てから「公開した」と報告する
