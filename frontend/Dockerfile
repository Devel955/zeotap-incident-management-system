FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY public ./public

ENV PORT=5173
ENV API_BASE_URL=http://backend:8080
EXPOSE 5173

CMD ["node", "server.js"]
