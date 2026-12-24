# hitachicm

## Overview

Provides an in-process `httptest`-backed Hitachi Configuration Manager REST API simulator for testing session lifecycle, forced `401` session expiration/re-auth, pool/port/host-group/WWN/LUN/LDEV payloads, and storage profile parity rules.

File: [simulator.go](./simulator.go).

## Interface

- **Defaults:**
  - `DefaultStorageDeviceID = "834000123456"` `[simulator.go:DefaultStorageDeviceID]`
  - `DefaultUsername = "monitor"` `[simulator.go:DefaultUsername]`
  - `DefaultPassword = "hitachi-ro"` `[simulator.go:DefaultPassword]`
- **Options:**
  - `SimulatorOption` `[simulator.go:SimulatorOption]`
  - `WithTLS() SimulatorOption` `[simulator.go:WithTLS]`
  - `WithStorageDeviceID(id string) SimulatorOption` `[simulator.go:WithStorageDeviceID]`
  - `WithCredentials(username, password string) SimulatorOption` `[simulator.go:WithCredentials]`
- **Simulator Lifecycle & Controls:**
  - `Simulator` `[simulator.go:Simulator]`
  - `NewSimulator(opts ...SimulatorOption) *Simulator` `[simulator.go:NewSimulator]`
  - `(*Simulator).URL() string` `[simulator.go:URL]`
  - `(*Simulator).Client() *http.Client` `[simulator.go:Client]`
  - `(*Simulator).Close()` `[simulator.go:Close]`
  - `(*Simulator).ForceNextUnauthorized(n int)` `[simulator.go:ForceNextUnauthorized]`
  - `(*Simulator).LoginCount() int` `[simulator.go:LoginCount]`
  - `(*Simulator).CallCount() int` `[simulator.go:CallCount]`
- **Simulated HTTP Routes** (prefix `/ConfigurationManager/v1/objects/storages/<storageDeviceID>`) `[simulator.go:handleRequest]`:
  - `POST /sessions` (Basic Auth; returns `sessionId`, `token`) `[simulator.go:handleLogin]`
  - `DELETE /sessions/<id>` (requires `Authorization: Session <token>`) `[simulator.go:handleLogout]`
  - `GET /pools` (3 pools, including pool `2` with `virtualVolumeCapacityRate: -1`) `[simulator.go:poolsData]`
  - `GET /ports` (4 FIBRE ports: `CL1-A`, `CL1-B`, `CL2-A`, `CL2-B`) `[simulator.go:portsData]`
  - `GET /ports/<portID>` (includes per-port `logins`) `[simulator.go:handlePortDetail]`
  - `GET /host-groups` (6 groups, including default empty group `0` `1A-G00` and masked group `5` `decomm-host-01`) `[simulator.go:hostGroupsData]`
  - `GET /host-wwns` (11 initiator WWN records) `[simulator.go:hostWWNsData]`
  - `GET /luns` (6 LUN mappings) `[simulator.go:lunsData]`
  - `GET /ldevs/<ldevID>` (LDEVs `100`, `101`, `200`, `300`, `301`, `400`) `[simulator.go:handleLDEVDetail]`

## Invariants

- **Read-only data endpoints:** Non-`GET` requests after session authentication return HTTP `405` (`read-only simulator`) `[simulator.go:handleRequest]`.
- **Session authentication:** All endpoints except `POST /sessions` require `Authorization: Session <token>` referencing an entry in `activeTokens`; invalid, missing, or expired tokens return HTTP `401` `[simulator.go:requireSession]`, `[simulator.go:parseSessionToken]`.
- **Forced 401 expiry:** `ForceNextUnauthorized(n)` clamps negative `n` to `0`, and each triggered `401` decrements `force401Remaining` and deletes the presented token from `activeTokens` `[simulator.go:ForceNextUnauthorized]`, `[simulator.go:requireSession]`.
- **Thread safety:** `loginSeq`, `callCount`, `force401Remaining`, and `activeTokens` are guarded by `mu sync.Mutex` `[simulator.go:Simulator]`.

## Side Effects

- Starts a local `httptest.Server` (HTTP or TLS when `WithTLS()` is passed) bound to an ephemeral loopback port until `Close()` is called `[simulator.go:NewSimulator]`, `[simulator.go:Close]`.
- Mutates internal in-memory session tokens and request/login counters `[simulator.go:handleRequest]`, `[simulator.go:handleLogin]`, `[simulator.go:handleLogout]`, `[simulator.go:requireSession]`.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
