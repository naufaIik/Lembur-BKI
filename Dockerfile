FROM node:24-alpine
WORKDIR /app
COPY . .
ENV NODE_ENV=production HOST=0.0.0.0 DB_FILE=/app/data/lembur.db
VOLUME /app/data
EXPOSE 3000
CMD ["node", "server.js"]
