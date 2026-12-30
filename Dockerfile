# 公開用イメージ(Google Cloud Run)。手順は deploy/deploy.sh と README.md。
FROM node:22-slim
ENV NODE_ENV=production
# 作品・許可リスト・招待コード: 起動時にバケットから復元し、動いている間は変更を同期する(MIRROR_GCS_BUCKET)
# 3D モデル(VRM): バケットを /mnt/assets にマウント
ENV ANIM_DATA=/tmp/anim ANIM_ASSETS=/mnt/assets
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
RUN mkdir -p /mnt/assets && chown node:node /mnt/assets
USER node
EXPOSE 8080
CMD ["node", "--import", "./server/mirrorPull.mjs", "server/server.mjs"]
