check:
  ./scripts/check.sh

dev:
  node scripts/dev-all.mjs 

# 不動産情報ライブラリの情報を取得するプロキシだけ起動する
proxy:
  pnpm --dir proxy dev --port 8788 --ip 0.0.0.0

build:
  vite build

preview:
  vite preview

manual_screenshots:
  node scripts/capture-manual-screenshots.mjs

benchmark_vector:
  node scripts/benchmark-vector-rendering.mjs

lint:
  eslint .

typecheck:
  tsc --noEmit

# テストを実行する
test:
  NODE_OPTIONS='--experimental-vm-modules' jest 

test_e2e:
  playwright test
