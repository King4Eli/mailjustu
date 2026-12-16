FROM node:22-alpine
RUN apk add --no-cache docker-cli docker-cli-compose
WORKDIR /opt/mailctl
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY mailctl.mjs reconcile.mjs ./
CMD ["node", "mailctl.mjs"]
