// Command fakehub stands in for the Hub while trying the agent: it prints
// every request body and answers with a fixed status.
package main

import (
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"time"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address")
	status := flag.Int("status", http.StatusNoContent, "status to answer with")
	token := flag.String("token", "", "if set, answer 401 to any other token")
	flag.Parse()
	log.Printf("fakehub on http://%s/api/v1/metrics", *addr)
	log.Fatal(http.ListenAndServe(*addr, handler(*status, *token, os.Stdout)))
}

func handler(status int, token string, out io.Writer) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/v1/metrics", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(io.LimitReader(r.Body, 2<<20))
		code := status
		if token != "" && r.Header.Get("Authorization") != "Bearer "+token {
			code = http.StatusUnauthorized
		}
		fmt.Fprintf(out, "--- %s %s, %d bytes -> %d\n%s", time.Now().Format(time.TimeOnly), r.RemoteAddr, len(body), code, body)
		w.WriteHeader(code)
	})
	return mux
}
