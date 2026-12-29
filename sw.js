self.addEventListener('push', (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch (err) {
    data = {};
  }

  e.waitUntil(
    self.registration.showNotification(data.title || 'Pact Party', {
      body: data.body || '',
      data: { url: data.url || '/#notifications' }
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data && e.notification.data.url ? e.notification.data.url : '/#notifications';

  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        const clientUrl = new URL(client.url);
        const targetPath = url.split('#')[0] || '/';
        if (clientUrl.pathname === targetPath || clientUrl.pathname === '/') {
          client.focus();
          if ('navigate' in client) {
            return client.navigate(url);
          }
          return;
        }
      }
      return clients.openWindow(url);
    })
  );
});
