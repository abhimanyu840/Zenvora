package hitachicm

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/storageengine"
	"github.com/abhimanyu840/Zenvora/collectors/internal/storageprofile"
)

type staticCreds struct {
	data map[string]string
}

func (s staticCreds) GetSecret(_ context.Context, _, _ string) (map[string]string, error) {
	return s.data, nil
}

func repoRoot(t *testing.T) string {
	t.Helper()
	// collectors/internal/storagepacks/hitachicm -> repo root is 4 levels up.
	root, err := filepath.Abs(filepath.Join("..", "..", "..", ".."))
	if err != nil {
		t.Fatalf("resolve repo root: %v", err)
	}
	return root
}

func loadSignedHitachiPack(t *testing.T) *storageprofile.ProfilePack {
	t.Helper()
	packPath := filepath.Join(repoRoot(t), "storage", "profiles", "packs", "hitachi-configuration-manager.json")
	raw, err := os.ReadFile(packPath)
	if err != nil {
		t.Fatalf("read pack %s: %v", packPath, err)
	}

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ed25519 keypair: %v", err)
	}
	sig := ed25519.Sign(priv, raw)

	// Verify unsigned pack is rejected by default.
	if _, err := storageprofile.LoadSignedPack(raw, nil, []ed25519.PublicKey{pub}, storageprofile.LoaderOptions{}); !errors.Is(err, storageprofile.ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature for unsigned pack, got %v", err)
	}

	pack, err := storageprofile.LoadSignedPack(raw, sig, []ed25519.PublicKey{pub}, storageprofile.LoaderOptions{})
	if err != nil {
		t.Fatalf("LoadSignedPack failed: %v", err)
	}
	return pack
}

func TestLoadSignedHitachiPack(t *testing.T) {
	pack := loadSignedHitachiPack(t)
	if pack.ID != "hitachi-configuration-manager" {
		t.Fatalf("expected pack id hitachi-configuration-manager, got %q", pack.ID)
	}
	if pack.Status != "experimental" {
		t.Fatalf("expected status experimental, got %q", pack.Status)
	}
	if pack.Auth.Type != "session_login" {
		t.Fatalf("expected auth.type session_login, got %q", pack.Auth.Type)
	}
}

func TestHitachiPackExecutesAgainstSimulator(t *testing.T) {
	pack := loadSignedHitachiPack(t)
	sim := NewSimulator()
	defer sim.Close()

	eng := storageengine.NewEngine(staticCreds{
		data: map[string]string{
			"username": DefaultUsername,
			"password": DefaultPassword,
		},
	})

	req := storageengine.PollRequest{
		TenantID:             "tenant-1",
		SiteID:               "SIFY",
		TargetID:             "vsp-g900-01",
		BaseURL:              sim.URL(),
		SecretRef:            "storage/SIFY/vsp-g900-01",
		Pack:                 pack,
		Vars:                 map[string]any{"storage_device_id": DefaultStorageDeviceID},
		AllowPrivate:         true,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
		RequestTimeout:       5 * time.Second,
	}

	res, err := eng.PollNow(context.Background(), req)
	if err != nil {
		t.Fatalf("PollNow failed: %v", err)
	}
	if sim.LoginCount() != 1 {
		t.Fatalf("expected 1 session login, got %d", sim.LoginCount())
	}
	if res.Calls < 8 {
		t.Fatalf("expected at least 8 API calls (pools, ports, 4 port details, host-groups, wwns, luns), got %d", res.Calls)
	}
	if len(res.Emitted) == 0 {
		t.Fatalf("expected emitted records, got 0")
	}

	// Verify 401 expiry triggers single re-auth and succeeds.
	sim.ForceNextUnauthorized(1)
	res2, err := eng.PollNow(context.Background(), req)
	if err != nil {
		t.Fatalf("PollNow after forced 401 failed: %v", err)
	}
	if sim.LoginCount() != 2 {
		t.Fatalf("expected 2 total session logins after 401 re-auth, got %d", sim.LoginCount())
	}
	if len(res2.Emitted) == 0 {
		t.Fatalf("expected emitted records after re-auth, got 0")
	}
}

func TestSimulatorEndpointsAndParityFixture(t *testing.T) {
	sim := NewSimulator()
	defer sim.Close()
	client := sim.Client()

	// 1. Verify parity fixture loads cleanly and matches expected counts.
	fixturePath := filepath.Join(repoRoot(t), "storage", "profiles", "fixtures", "hitachi-cm", "expected-oneview-parity.json")
	fixtureRaw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("read parity fixture: %v", err)
	}
	var parity struct {
		StorageDeviceID string           `json:"storageDeviceId"`
		HostGroups      []map[string]any `json:"host_groups"`
		Pools           []map[string]any `json:"pools"`
	}
	if err := json.Unmarshal(fixtureRaw, &parity); err != nil {
		t.Fatalf("unmarshal parity fixture: %v", err)
	}
	if len(parity.HostGroups) != 6 || len(parity.Pools) != 3 {
		t.Fatalf("expected 6 host groups and 3 pools in parity fixture, got %d host groups and %d pools", len(parity.HostGroups), len(parity.Pools))
	}

	// 2. Login via Basic Auth to obtain Session token.
	loginReq, _ := http.NewRequest(http.MethodPost, sim.URL()+"/ConfigurationManager/v1/objects/storages/"+DefaultStorageDeviceID+"/sessions", nil)
	loginReq.SetBasicAuth(DefaultUsername, DefaultPassword)
	loginResp, err := client.Do(loginReq)
	if err != nil {
		t.Fatalf("login request: %v", err)
	}
	defer loginResp.Body.Close()
	if loginResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 login, got %d", loginResp.StatusCode)
	}
	var loginBody struct {
		SessionID int    `json:"sessionId"`
		Token     string `json:"token"`
	}
	if err := json.NewDecoder(loginResp.Body).Decode(&loginBody); err != nil {
		t.Fatalf("decode login response: %v", err)
	}
	if loginBody.Token == "" {
		t.Fatalf("expected non-empty session token")
	}

	// 3. Check pools including -1 unlimited sentinel.
	poolsReq, _ := http.NewRequest(http.MethodGet, sim.URL()+"/ConfigurationManager/v1/objects/storages/"+DefaultStorageDeviceID+"/pools", nil)
	poolsReq.Header.Set("Authorization", "Session "+loginBody.Token)
	poolsResp, err := client.Do(poolsReq)
	if err != nil {
		t.Fatalf("pools request: %v", err)
	}
	defer poolsResp.Body.Close()
	var poolsBody struct {
		Data []struct {
			PoolID                    int `json:"poolId"`
			VirtualVolumeCapacityRate int `json:"virtualVolumeCapacityRate"`
		} `json:"data"`
	}
	if err := json.NewDecoder(poolsResp.Body).Decode(&poolsBody); err != nil {
		t.Fatalf("decode pools: %v", err)
	}
	if len(poolsBody.Data) != 3 || poolsBody.Data[2].VirtualVolumeCapacityRate != -1 {
		t.Fatalf("expected 3 pools with pool[2].virtualVolumeCapacityRate == -1, got %+v", poolsBody.Data)
	}

	// 4. Check ldevs/{ldev_id}.
	ldevReq, _ := http.NewRequest(http.MethodGet, sim.URL()+"/ConfigurationManager/v1/objects/storages/"+DefaultStorageDeviceID+"/ldevs/100", nil)
	ldevReq.Header.Set("Authorization", "Session "+loginBody.Token)
	ldevResp, err := client.Do(ldevReq)
	if err != nil {
		t.Fatalf("ldev request: %v", err)
	}
	defer ldevResp.Body.Close()
	if ldevResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for ldev 100, got %d", ldevResp.StatusCode)
	}

	// 5. Logout invalidates session token.
	logoutReq, _ := http.NewRequest(http.MethodDelete, sim.URL()+"/ConfigurationManager/v1/objects/storages/"+DefaultStorageDeviceID+"/sessions/101", nil)
	logoutReq.Header.Set("Authorization", "Session "+loginBody.Token)
	logoutResp, err := client.Do(logoutReq)
	if err != nil {
		t.Fatalf("logout request: %v", err)
	}
	defer logoutResp.Body.Close()
	if logoutResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on logout, got %d", logoutResp.StatusCode)
	}
}
