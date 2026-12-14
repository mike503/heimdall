MODULE  := github.com/mike503/heimdall
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
VERSION_STRIPPED := $(patsubst v%,%,$(VERSION))
GOOS    ?= $(shell go env GOOS)
GOARCH  ?= $(shell go env GOARCH)
BIN     := bin/heimdall
DISTDIR := dist
DISTBIN := $(DISTDIR)/heimdall-client-$(VERSION_STRIPPED)-$(GOOS)-$(GOARCH)
LDFLAGS := -s -w -X $(MODULE)/internal/cli.Version=$(VERSION_STRIPPED)

.PHONY: all build test vet fmt tidy smoke dist dist-all dist-windows clean install

all: test build

build:
	CGO_ENABLED=0 go build -ldflags='$(LDFLAGS)' -o $(BIN) ./cmd/heimdall

test:
	go test ./...

vet:
	go vet ./...

fmt:
	gofmt -w $$(find . -name '*.go' -not -path './.git/*')

tidy:
	go mod tidy

smoke: build
	$(BIN) version
	$(BIN) help >/dev/null

dist:
	@mkdir -p $(DISTDIR)
	CGO_ENABLED=0 GOOS=$(GOOS) GOARCH=$(GOARCH) go build -ldflags='$(LDFLAGS)' -o $(DISTBIN) ./cmd/heimdall
	cd $(DISTDIR) && sha256sum "$$(basename $(DISTBIN))" > "$$(basename $(DISTBIN)).sha256"

# Cross-compile targets used in CI / release
dist-all:
	$(MAKE) dist GOOS=linux GOARCH=amd64
	$(MAKE) dist GOOS=linux GOARCH=arm64
	$(MAKE) dist-windows

dist-windows:
	@mkdir -p $(DISTDIR)
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -ldflags='$(LDFLAGS)' -o $(DISTDIR)/heimdall-client-$(VERSION_STRIPPED)-windows-amd64.exe ./cmd/heimdall
	cd $(DISTDIR) && sha256sum heimdall-client-$(VERSION_STRIPPED)-windows-amd64.exe > heimdall-client-$(VERSION_STRIPPED)-windows-amd64.exe.sha256

clean:
	rm -rf bin/ $(DISTDIR)/

install: build
	install -m 755 $(BIN) $${GOBIN:-$$HOME/go/bin}/heimdall
