// Package nonce generates UUID v7 run nonces.
package nonce

import "github.com/google/uuid"

// New returns a UUID v7 string for use as a run nonce.
func New() (string, error) {
	u, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	return u.String(), nil
}
