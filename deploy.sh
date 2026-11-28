#!/bin/sh
# Stamp the deploy time (KST) into the app, commit it, push, and deploy to Vercel.
set -e
cd "$(dirname "$0")"
echo "export const BUILD = \"$(TZ=Asia/Seoul date '+%Y.%m.%d %H:%M')\";" > app/version.js
git add -A app && git commit -q -m "배포 $(cat app/version.js | cut -d'"' -f2)" || true
git push -q
npx --yes vercel@latest deploy --prod --yes >/dev/null
echo "deployed $(cut -d'"' -f2 app/version.js)"
