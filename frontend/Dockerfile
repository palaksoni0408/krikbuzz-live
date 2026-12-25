FROM node:22-alpine
# Built into the pages, so it has to be known when the image is made.
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev && chown -R node .next
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["npm", "start"]
