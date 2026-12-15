package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandler(t *testing.T) {
	var out strings.Builder
	h := handler(204, "good", &out)
	for token, want := range map[string]int{"good": 204, "bad": 401} {
		r := httptest.NewRequest("POST", "/api/v1/metrics", strings.NewReader("@ts 1\n"))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("token %s: %d, want %d", token, w.Code, want)
		}
	}
	if !strings.Contains(out.String(), "6 bytes -> 204\n@ts 1\n") {
		t.Errorf("output %q", out.String())
	}
}
