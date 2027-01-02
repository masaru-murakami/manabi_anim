#!/usr/bin/env bash
# Cloud Run(gamefes)へ公開する。何度実行してもよい(更新もこのスクリプト)。
#   bash deploy/deploy.sh
# ログインの設定は、同じプロジェクトの manabi-manzai から引き継ぐ(マナビ apps ランチャーと同じ):
#   GOOGLE_CLIENT_ID … 同じ OAuth クライアント(初回は「承認済みの JavaScript 生成元」に、表示される URL を追加する)
#   LEARNING_ADMINS  … manabi-manzai の MANZAI_ADMINS(上書きするなら LEARNING_ADMINS=a@x,b@y bash deploy/deploy.sh)
# ログインできるのは、管理者・学校のドメイン(LEARNING_ALLOWED_DOMAINS。無ければ manabi-avatar と同じ)・管理画面の許可リスト・招待コード。
# 作品・許可リスト・招待コードは Cloud Storage のバケット(anim-data-<番号>)に同期する。
# 3D モデル(VRM)は別のバケット(anim-assets-<番号>)に置き、/mnt/assets にマウントする(マナビ漫画と同じ)。
#   漫画とモデルを共用するときは、漫画のモデル用バケットを指定する(一度つなげば、次からは指定しなくてよい): ASSET_BUCKET=<漫画のバケット> bash deploy/deploy.sh
#   (漫画が別のプロジェクトにあるときは、そのバケットの権限を、漫画側の管理者が付ける。足りなければ手順を表示して止まる)
set -euo pipefail
export MSYS2_ARG_CONV_EXCL="/mnt/;volume=;name=;^|^" # Windows の Git Bash が、/mnt/assets を Windows のパスに書き換えるのを防ぐ(ほかの環境では何もしない)
cd "$(dirname "$0")/.."
PROJECT=${PROJECT:-gamefes} REGION=${REGION:-asia-northeast1} SERVICE=${SERVICE:-manabi-anim} FROM=${FROM:-manabi-manzai}
die() { echo "エラー: $*" >&2; exit 1; }
envof() { gcloud run services describe "$1" --project "$PROJECT" --region "$REGION" --format=json 2>/dev/null |
  node -e 'const s=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log((s.spec.template.spec.containers[0].env??[]).find((e)=>e.name===process.argv[1])?.value??"")' "$2" 2>/dev/null || true; }

CLIENT_ID=${GOOGLE_CLIENT_ID:-$(envof "$SERVICE" GOOGLE_CLIENT_ID)}; CLIENT_ID=${CLIENT_ID:-$(envof "$FROM" GOOGLE_CLIENT_ID)}
ADMINS=${LEARNING_ADMINS:-$(envof "$SERVICE" LEARNING_ADMINS)}; ADMINS=${ADMINS:-$(envof "$FROM" MANZAI_ADMINS)}
DOMAINS=${LEARNING_ALLOWED_DOMAINS:-$(envof "$SERVICE" LEARNING_ALLOWED_DOMAINS)}; DOMAINS=${DOMAINS:-$(envof manabi-avatar LEARNING_ALLOWED_DOMAINS)}
[ -n "$CLIENT_ID" ] || die "GOOGLE_CLIENT_ID が見つかりません(gcloud のログイン切れのことがあります: gcloud auth login)"
[ -n "$ADMINS" ] || die "管理者(LEARNING_ADMINS)が見つかりません"
[ -n "$DOMAINS" ] || die "学校のドメイン(LEARNING_ALLOWED_DOMAINS)が見つかりません"

SA_NAME=anim-run SA=anim-run@$PROJECT.iam.gserviceaccount.com SECRET=anim-session-secret
NUM=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)') BUCKET=${BUCKET:-anim-data-$NUM}
# モデルのバケット: マウント済みならそれを使い続ける
MOUNTED=$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format=json 2>/dev/null |
  node -e 'const s=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log((s.spec.template.spec.volumes??[]).find((v)=>v.name==="assets")?.csi.volumeAttributes.bucketName??"")' 2>/dev/null || true)
OWN_ASSETS=anim-assets-$NUM ASSET_BUCKET=${ASSET_BUCKET:-${MOUNTED:-anim-assets-$NUM}}
SWITCH=""
if [ -n "$MOUNTED" ] && [ "$MOUNTED" != "$ASSET_BUCKET" ]; then # 切り替えるのは、今のバケットにモデルが無いと確かめられたときだけ
  OBJS=$(gcloud storage ls "gs://$MOUNTED/**" 2>&1) || case "$OBJS" in *"matched no objects"*) OBJS="";; *) die "今のバケット $MOUNTED の中を確かめられません: $OBJS";; esac
  ! grep -q '\.vrm$' <<<"$OBJS" || die "今のバケット $MOUNTED にモデルがあります。$ASSET_BUCKET へ移してから、もう一度実行してください"
  SWITCH=1
fi
echo "プロジェクト: $PROJECT / サービス: $SERVICE ($REGION)"
echo "管理者: $(echo "$ADMINS" | tr ',' '\n' | wc -l | tr -d ' ') 人 / 学校のドメイン: $DOMAINS / 保存バケット: $BUCKET / モデル: $ASSET_BUCKET"

gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com storage.googleapis.com --project "$PROJECT"
gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1 || { gcloud iam service-accounts create "$SA_NAME" --project "$PROJECT" --display-name "manabi-anim"; sleep 10; }
# ログインの署名鍵は最初の1回だけ作る(変えると全員がログインし直しになる)
if ! gcloud secrets describe "$SECRET" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud secrets create "$SECRET" --project "$PROJECT" --replication-policy automatic >/dev/null
  openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add "$SECRET" --project "$PROJECT" --data-file=- >/dev/null
fi
gcloud secrets add-iam-policy-binding "$SECRET" --project "$PROJECT" --member "serviceAccount:$SA" --role roles/secretmanager.secretAccessor >/dev/null
# 作品と 3D モデルの保存先(外から直接は見えないバケット)
make_bucket() {
  gcloud storage buckets describe "gs://$1" >/dev/null 2>&1 || gcloud storage buckets create "gs://$1" --project "$PROJECT" --location "$REGION" --uniform-bucket-level-access --public-access-prevention
  gcloud storage buckets add-iam-policy-binding "gs://$1" --member "serviceAccount:$SA" --role roles/storage.objectAdmin >/dev/null
}
make_bucket "$BUCKET"
if [ "$ASSET_BUCKET" = "$OWN_ASSETS" ]; then make_bucket "$ASSET_BUCKET"
elif { [ -z "$MOUNTED" ] || [ -n "$SWITCH" ]; } && [ -z "${ASSET_GRANTED:-}" ]; then # 漫画と共用するバケット。無いときに作ってしまわない
  gcloud storage buckets add-iam-policy-binding "gs://$ASSET_BUCKET" --member "serviceAccount:$SA" --role roles/storage.objectAdmin >/dev/null || die "gs://$ASSET_BUCKET を使う権限を付けられません。漫画のプロジェクトの管理者が、次を実行してから、ASSET_GRANTED=1 も付けて、もう一度実行してください:
  gcloud storage buckets add-iam-policy-binding gs://$ASSET_BUCKET --member serviceAccount:$SA --role roles/storage.objectAdmin"
fi
# モデルのバケットのマウントは、まだ付いていないときだけ足す
MOUNT=(--execution-environment gen2)
[ -z "$SWITCH" ] || MOUNT+=(--remove-volume-mount /mnt/assets --remove-volume assets)
{ [ -n "$MOUNTED" ] && [ -z "$SWITCH" ]; } || MOUNT+=(--add-volume "name=assets,type=cloud-storage,bucket=$ASSET_BUCKET,mount-options=uid=1000;gid=1000" --add-volume-mount "volume=assets,mount-path=/mnt/assets")

# ランチャーのクラス台帳(保存してよい人)。manabi-launcher の deploy/connect-access.sh でつないだあとは、公開し直しても外さない
ACCESS_VARS="" ACCESS_SECRETS=""
if gcloud secrets describe manabi-access-token --project "$PROJECT" >/dev/null 2>&1; then
  gcloud secrets add-iam-policy-binding manabi-access-token --project "$PROJECT" --member "serviceAccount:$SA" --role roles/secretmanager.secretAccessor >/dev/null
  ACCESS_VARS="|LAUNCHER_ACCESS_URL=$(gcloud run services describe manabi-launcher --project "$PROJECT" --region "$REGION" --format='value(status.url)')"
  ACCESS_SECRETS=",ACCESS_API_TOKEN=manabi-access-token:latest"
fi

# 作品の同期は1台が前提(--max-instances 1)
gcloud run deploy "$SERVICE" --project "$PROJECT" --region "$REGION" --source . \
  --service-account "$SA" --allow-unauthenticated \
  --min-instances 0 --max-instances 1 --cpu 1 --memory 1Gi "${MOUNT[@]}" \
  --set-env-vars "^|^GOOGLE_CLIENT_ID=$CLIENT_ID|LEARNING_ADMINS=$ADMINS|LEARNING_ALLOWED_DOMAINS=$DOMAINS|MIRROR_GCS_BUCKET=$BUCKET$ACCESS_VARS" \
  --set-secrets "LEARNING_TOKEN_SECRET=$SECRET:latest$ACCESS_SECRETS"

URL=https://$SERVICE-$NUM.$REGION.run.app # Google ログインはこの URL で使う(もう1つの *.a.run.app の URL では origin が合わない)
echo
echo "公開しました: $URL"
echo "初回は、Google Cloud コンソールの「認証情報」→ OAuth クライアントの「承認済みの JavaScript 生成元」に、この URL を追加してください。"
