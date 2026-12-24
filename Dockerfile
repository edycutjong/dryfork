# The command line tool as a container, built from the same package that npm would install.
#   docker run --rm ghcr.io/edycutjong/dryfork what-if --netuid 114 --set epoch_consensus=null --offline
FROM node:25-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370 AS pack
WORKDIR /src
COPY . .
RUN npm pack --silent --pack-destination /out

FROM node:25-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370
COPY --from=pack /out/ /tmp/pack/
WORKDIR /opt/dryfork
RUN npm install --omit=dev --no-fund --no-audit /tmp/pack/dryfork-*.tgz \
 && ln -s /opt/dryfork/node_modules/.bin/dryfork /usr/local/bin/dryfork \
 && rm -rf /tmp/pack /root/.npm \
 && mkdir /work && chown node:node /work
USER node
WORKDIR /work
ENTRYPOINT ["dryfork"]
CMD ["--help"]
