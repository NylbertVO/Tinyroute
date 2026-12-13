import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { EmptyState } from './EmptyState';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorBoundary } from './ErrorBoundary';
import { BreakdownCard } from './AnalyticsCharts';
import { PaginationControls } from './admin/PaginationControls';

test('ErrorBoundary redacts raw runtime exceptions and provides friendly permission/offline messages', () => {
  const genericState = ErrorBoundary.getDerivedStateFromError(
    new Error('SECRET_INTERNAL_STACK_TRACE_XYZ'),
  );
  assert.equal(genericState.hasError, true);
  assert.doesNotMatch(genericState.message, /SECRET_INTERNAL_STACK_TRACE_XYZ/);

  const permissionState = ErrorBoundary.getDerivedStateFromError(
    new Error(JSON.stringify({ error: 'PERMISSION_DENIED on /users/u1' })),
  );
  assert.match(permissionState.message, /do not have permission/i);

  const offlineState = ErrorBoundary.getDerivedStateFromError(
    new Error(JSON.stringify({ error: 'Client is offline / backend unavailable' })),
  );
  assert.match(offlineState.message, /could not reach the database/i);
});

test('EmptyState and ConfirmDialog render accessible markup and escape untrusted content', () => {
  const emptyHtml = renderToStaticMarkup(
    React.createElement(EmptyState, {
      title: 'No links <script>alert(1)</script>',
      description: 'Create your first link to begin.',
    }),
  );
  assert.match(emptyHtml, /No links &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(emptyHtml, /<script>/);

  const closedDialog = renderToStaticMarkup(
    React.createElement(ConfirmDialog, {
      open: false,
      title: 'Delete link?',
      description: 'This cannot be undone.',
      confirmLabel: 'Delete',
      onConfirm: () => {},
      onCancel: () => {},
    }),
  );
  assert.equal(closedDialog, '');

  const openDialog = renderToStaticMarkup(
    React.createElement(ConfirmDialog, {
      open: true,
      title: 'Delete /r/demo?',
      description: 'This permanently removes the link.',
      confirmLabel: 'Delete permanently',
      onConfirm: () => {},
      onCancel: () => {},
    }),
  );
  assert.match(openDialog, /role="dialog"/);
  assert.match(openDialog, /aria-modal="true"/);
  assert.match(openDialog, /Delete permanently/);
});

test('BreakdownCard renders traffic breakdown safely and escapes hostile referrer strings', () => {
  const html = renderToStaticMarkup(
    React.createElement(BreakdownCard, {
      title: 'Referring sources',
      items: [
        { label: 'github.com', count: 8, percentage: 80 },
        { label: '<img src=x onerror=alert(1)>', count: 2, percentage: 20 },
      ],
      footnote: 'Raw IP addresses are never stored.',
    }),
  );
  assert.match(html, /github\.com/);
  assert.match(html, /8 \(80%\)/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /Raw IP addresses are never stored\./);
});

test('PaginationControls renders accurate item range and disables boundary buttons', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(PaginationControls, {
        page: 1,
        totalPages: 3,
        total: 42,
        pageSize: 15,
        onPageChange: () => {},
      }),
    ),
  );
  assert.match(html, /Showing 1–15 of 42/);
  assert.match(html, /1 \/ 3/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>[\s\S]*Previous/);
});
