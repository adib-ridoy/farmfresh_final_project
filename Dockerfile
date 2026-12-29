FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p public/uploads

ENV NODE_ENV=production
EXPOSE 3000

USER node

CMD ["node", "index.js"]
