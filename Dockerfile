FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    INVENTAR_DB=/data/inventar.sqlite \
    PORT=3000
COPY package.json ./
COPY server ./server
COPY public ./public
COPY agent ./agent
COPY scripts ./scripts
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
