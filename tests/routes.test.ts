import { describe, expect, it } from 'vitest'
import { canNavigateHash, isAuthPopup, isAuthUrl, matchRoute, normalizeBaseUrl, routeFromUrl, routeUrl, sameOrigin } from '../src/routes'

describe('routes', () => {
  it('builds hash URLs and normalizes base URLs', () => {
    expect(routeUrl('https://hermes.example.com/', '/profiles')).toBe('https://hermes.example.com/#/profiles')
    expect(routeUrl('https://example.com/app/', 'cron')).toBe('https://example.com/app/#/cron')
    expect(normalizeBaseUrl('https://example.com/app/?query=x#fragment')).toBe('https://example.com/app')
    expect(() => normalizeBaseUrl('file:///etc/passwd')).toThrow()
    expect(() => normalizeBaseUrl('https://user:pass@example.com')).toThrow()
  })
  it('matches hash sections, including nested paths and queries', () => {
    expect(routeFromUrl('https://hermes.example.com/#/capabilities/123?x=1')).toBe('/capabilities/123')
    expect(matchRoute('https://hermes.example.com/#/capabilities/123?x=1').label).toBe('Hermes Market')
    expect(matchRoute('https://hermes.example.com/#/cron').label).toBe('Routines')
    expect(matchRoute('https://hermes.example.com/#/profiles-extra').label).toBe('Chats')
  })
  it('only uses hash navigation for same-origin non-login pages', () => {
    expect(sameOrigin('https://example.com:443/x', 'https://example.com')).toBe(true)
    expect(canNavigateHash('https://example.com/#/profiles', 'https://example.com')).toBe(true)
    expect(canNavigateHash('https://example.com/login', 'https://example.com')).toBe(false)
    expect(canNavigateHash('https://example.com/#/auth/login', 'https://example.com')).toBe(false)
    expect(canNavigateHash('https://other.example/#/', 'https://example.com')).toBe(false)
  })
  it('keeps only known identity-provider pages in-app for sign-in', () => {
    expect(isAuthUrl('https://accounts.google.com/o/oauth2/v2/auth?client_id=x')).toBe(true)
    expect(isAuthUrl('https://accounts.youtube.com/accounts/SetSID')).toBe(true)
    expect(isAuthUrl('http://accounts.google.com/')).toBe(false)
    expect(isAuthUrl('https://accounts.google.com.evil.example/')).toBe(false)
    expect(isAuthUrl('https://antigravity.google.com/')).toBe(false)
    expect(isAuthUrl('not a url')).toBe(false)
  })
  it('keeps only auth and blank OAuth popups in-app', () => {
    expect(isAuthPopup('https://accounts.google.com/o/oauth2/v2/auth?client_id=x', 'foreground-tab')).toBe(true)
    expect(isAuthPopup('about:blank', 'new-window')).toBe(true)
    expect(isAuthPopup('https://antigravity.google.com/', 'new-window')).toBe(false)
    expect(isAuthPopup('https://other.example/share', 'foreground-tab')).toBe(false)
    expect(isAuthPopup('about:blank', 'foreground-tab')).toBe(false)
  })
})
