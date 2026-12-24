# The command line tool as a container, built from the same package that npm would install.
#   docker run --rm ghcr.io/edycutjong/dryfork what-if --netuid 114 --set epoch_consensus=null --offline
FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS pack
WORKDIR /src
COPY . .
RUN mkdir /out && npm pack --silent --pack-destination /out

FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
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
