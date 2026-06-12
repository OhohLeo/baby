#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

info() { echo -e "\033[1;34m[INFO]\033[0m $*"; }
error() { echo -e "\033[1;31m[ERROR]\033[0m $*" >&2; }

usage() {
    echo "Usage: $0 [OPTIONS]"
    echo ""
    echo "Options:"
    echo "  --build    Rebuild Docker images before starting"
    echo "  --down     Stop and remove all containers"
    echo "  --logs     Follow logs after starting"
    echo "  -h, --help Show this help message"
}

ACTION="up"
BUILD_FLAG=""
FOLLOW_LOGS=false

while [[ $# -gt 0 ]]; do
    case "$1" in
        --build)
            BUILD_FLAG="--build"
            shift
            ;;
        --down)
            ACTION="down"
            shift
            ;;
        --logs)
            FOLLOW_LOGS=true
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            error "Unknown option: $1"
            usage
            exit 1
            ;;
    esac
done

case "$ACTION" in
    up)
        info "Starting UI + Mock API..."
        docker compose -f "$SCRIPT_DIR/docker-compose.yml" up $BUILD_FLAG -d
        info "Services started:"
        info "  UI (Expo web):  http://localhost:8081"
        info "  Mock API:       http://localhost:3001"
        if [ "$FOLLOW_LOGS" = true ]; then
            docker compose -f "$SCRIPT_DIR/docker-compose.yml" logs -f
        fi
        ;;
    down)
        info "Stopping all services..."
        docker compose -f "$SCRIPT_DIR/docker-compose.yml" down
        info "All services stopped"
        ;;
esac
