FROM node:20-alpine

WORKDIR /app

COPY package.json ./
RUN npm ci --production 2>/dev/null || npm install --production

COPY server.js ./
COPY public/ ./public/

EXPOSE 8080

CMD ["node", "server.js"]
