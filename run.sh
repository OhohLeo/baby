#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="$SCRIPT_DIR/docker-compose.yml"

info() { echo -e "\033[1;34m[INFO]\033[0m $*"; }
error() { echo -e "\033[1;31m[ERROR]\033[0m $*" >&2; }

usage() {
    echo "Usage: $0 [COMMAND] [OPTIONS]"
    echo ""
    echo "Commands:"
    echo "  start    Start UI + Mock API (default)"
    echo "  stop     Stop and remove all containers"
    echo ""
    echo "Options (for start):"
    echo "  --build    Rebuild Docker images before starting"
    echo "  --logs     Follow logs after starting"
    echo ""
    echo "Options (for stop):"
    echo "  --clean    Remove containers, networks, volumes, and orphans"
    echo "  -h, --help Show this help message"
}

ACTION="start"
BUILD_FLAG=""
FOLLOW_LOGS=false
CLEAN=false

while [[ $# -gt 0 ]]; do
    case "$1" in
        start|stop)
            ACTION="$1"
            shift
            ;;
        --build)
            BUILD_FLAG="--build"
            shift
            ;;
        --logs)
            FOLLOW_LOGS=true
            shift
            ;;
        --clean)
            CLEAN=true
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
    start)
        info "Starting UI + Mock API..."
        docker compose -f "$COMPOSE_FILE" --profile local up $BUILD_FLAG -d
        info "Services started:"
        info "  UI (Expo web):  http://localhost:8081"
        info "  Mock API:       http://localhost:3001"
        if [ "$FOLLOW_LOGS" = true ]; then
            docker compose -f "$COMPOSE_FILE" --profile local logs -f
        fi
        ;;
    stop)
        if [ "$CLEAN" = true ]; then
            info "Cleaning all services, volumes, and orphans..."
            docker compose -f "$COMPOSE_FILE" --profile local down -v --remove-orphans
            info "All services cleaned"
        else
            info "Stopping all services..."
            docker compose -f "$COMPOSE_FILE" --profile local down
            info "All services stopped"
        fi
        ;;
esac
