# node version
ARG NODE_VERSION=24

# pot provider version
ARG POT_PROVIDER_VERSION=2.0.2

# rust version
ARG RUST_VERSION=1.101

# s6-overlay version
ARG S6_OVERLAY_VERSION=3.2.1.0

FROM node:${NODE_VERSION} AS pot_provider_build_image

ARG POT_PROVIDER_VERSION

ENV POT_PROVIDER_VERSION ${POT_PROVIDER_VERSION}

RUN git clone --single-branch --branch ${POT_PROVIDER_VERSION} https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /pot-provider && \
    cd /pot-provider/server && \
    npm install && \
    npm install --no-save esbuild && \
    npx esbuild src/main.ts --bundle --platform=node --target=node${NODE_VERSION} --format=cjs --external:canvas --external:jsdom --minify --outfile=bundle.cjs && \
    node -e "const p=require('./package.json');require('fs').writeFileSync('package.json',JSON.stringify({name:p.name,version:p.version,dependencies:{canvas:p.dependencies.canvas,jsdom:p.dependencies.jsdom}},null,2))" && \
    rm -rf node_modules package-lock.json build && \
    npm install --omit=dev --no-fund --no-audit

FROM node:${NODE_VERSION} AS client_build_image

ARG HITSTER_BRANCH
ARG HITSTER_VERSION

ENV HITSTER_BRANCH ${HITSTER_BRANCH}
ENV HITSTER_VERSION ${HITSTER_VERSION}

WORKDIR /app

# build cache first

COPY ./client/package.json ./client/package-lock.json /app/

RUN npm install && rm /app/*.json 

# build everything else

COPY ./client/ /app/

RUN npm run build

FROM rust:${RUST_VERSION}-slim-trixie AS chef
RUN apt-get update && \
    apt-get -y install libssl-dev pkg-config && \
    cargo install cargo-chef --locked && \
    rm -rf /var/lib/apt/lists/*
WORKDIR /hitster

FROM chef AS planner
COPY ./Cargo.lock ./Cargo.toml ./
COPY ./cli/Cargo.toml ./cli/
COPY ./core/Cargo.toml ./core/
COPY ./server/Cargo.toml ./server/
COPY ./cli/src ./cli/src
COPY ./core/src ./core/src
COPY ./server/src ./server/src
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS server_build_image
# build dependencies only — cached unless the dep graph (recipe.json) changes
COPY --from=planner /hitster/recipe.json recipe.json
RUN cargo chef cook --release --recipe-path recipe.json --no-default-features --features yt_dl && \
    cargo chef cook --release --recipe-path recipe.json -p hitster-cli

# now copy real source and build the workspace crates against the cached deps
COPY ./Cargo.lock ./Cargo.toml ./
COPY ./cli/Cargo.toml ./cli/Cargo.toml
COPY ./core/Cargo.toml ./core/Cargo.toml
COPY ./server/Cargo.toml ./server/Cargo.toml
COPY ./.sqlx ./.sqlx
COPY ./etc ./etc
COPY ./server/migrations ./server/migrations
COPY ./server/src ./server/src
COPY ./core/src ./core/src
COPY ./cli/src ./cli/src

RUN SQLX_OFFLINE=true cargo build --release --no-default-features --features yt_dl && \
    cargo build --release -p hitster-cli

# our final bases, platform-dependent

# x64
FROM debian:trixie-slim AS build_amd64

ARG S6_OVERLAY_VERSION

ONBUILD ADD https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz /opt/ffmpeg.tar.xz
ONBUILD ADD https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}/s6-overlay-x86_64.tar.xz /tmp/s6-overlay.tar.xz

# arm64
FROM debian:trixie-slim AS build_arm64

ARG S6_OVERLAY_VERSION

ONBUILD ADD https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linuxarm64-gpl.tar.xz /opt/ffmpeg.tar.xz
ONBUILD ADD https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}/s6-overlay-aarch64.tar.xz /tmp/s6-overlay.tar.xz

FROM build_${TARGETARCH}

ARG NODE_VERSION
ARG S6_OVERLAY_VERSION

WORKDIR /hitster

ENV CLIENT_DIRECTORY=/hitster/client
ENV DATABASE_URL=sqlite:///hitster.sqlite
ENV DOWNLOAD_DIRECTORY=/hits
ENV NODE_VERSION=${NODE_VERSION}
ENV POT_PROVIDER_PORT=4416
ENV PATH="$PATH:/opt/ffmpeg/bin/"

EXPOSE 8000

VOLUME [ "/hits", "/hitster.sqlite" ]

# install s6-overlay

ADD https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}/s6-overlay-noarch.tar.xz /tmp

# prepare the OS

RUN DEBIAN_FRONTEND=noninteractive apt-get update && \
    apt-get -y install --no-install-recommends libssl-dev ca-certificates python3 python3-mutagen python3-pip xz-utils && \
    pip3 install --no-cache-dir --break-system-packages ffmpeg-normalize && \
    mkdir /opt/ffmpeg && \
    tar xf /opt/ffmpeg.tar.xz -C /opt/ffmpeg/ --strip-components 1 && \
    tar -C / -Jxpf /tmp/s6-overlay-noarch.tar.xz && \
    tar -C / -Jxpf /tmp/s6-overlay.tar.xz && \
    apt-get purge -y --auto-remove python3-pip xz-utils && \
    apt-get clean && \
    rm /opt/ffmpeg.tar.xz && \
    rm /tmp/s6-overlay-noarch.tar.xz && \
    rm /tmp/s6-overlay.tar.xz && \
    rm -rf /var/lib/apt/lists/* && \
    mkdir /.cache && \
    chmod 777 /.cache

# yt-dlp

ADD --chmod=777 https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp /usr/local/bin/yt-dlp

# copy the build artifacts from the build stage
COPY --from=server_build_image /hitster/target/release/hitster-server /hitster/server
COPY --from=server_build_image /hitster/target/release/hitster-cli /hitster/cli
COPY --from=client_build_image /app/dist /hitster/client
COPY --from=pot_provider_build_image /pot-provider/server/bundle.cjs /pot-provider/bundle.cjs
COPY --from=pot_provider_build_image /pot-provider/server/node_modules /pot-provider/node_modules
COPY --from=pot_provider_build_image /pot-provider/plugin /etc/yt-dlp/plugins/bgutil-ytdlp-pot-provider
COPY --from=pot_provider_build_image /usr/local/bin/node /usr/local/bin/node

# setup s6-overlay
# /etc/yt-dlp.conf is written by the hitster service on startup, so that it
# can point the bgutil plugin at POT_PROVIDER_PORT
COPY ./docker/s6-rc.d /etc/s6-overlay/s6-rc.d

# set the startup command to run your binary
ENTRYPOINT [ "/init" ]
