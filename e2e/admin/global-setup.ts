/**
 * Runs once, after Playwright has started the in-memory API and the admin panel and before any
 * page is opened: fills the API with the made-up day the sweep reads.
 */
import { ADMIN_TOKEN, API_ORIGIN } from './env';
import { seedAdminData } from './seed';

export default async function globalSetup() {
  const summary = await seedAdminData(API_ORIGIN, ADMIN_TOKEN);
  const orders = Object.entries(summary.orders)
    .map(([status, count]) => `${count} ${status.toLowerCase().replace(/_/g, ' ')}`)
    .join(', ');
  // eslint-disable-next-line no-console
  console.log(
    `[admin sweep] seeded ${summary.customers} customers; orders: ${orders}; plus ${summary.extras.join(', ')}.`,
  );
}
