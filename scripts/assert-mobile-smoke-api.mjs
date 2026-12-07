const baseUrl = process.env.VOW_MOBILE_SMOKE_API_URL || 'http://127.0.0.1:4178';
const minimum = Number(process.env.VOW_MOBILE_SMOKE_MIN_REQUESTS || 2);
if (!Number.isInteger(minimum) || minimum < 2) throw new Error('invalid_mobile_smoke_min_requests');

let verified = false;
for (let attempt = 0; attempt < 30; attempt += 1) {
  const response = await fetch(new URL('/__smoke/status', baseUrl));
  if (!response.ok) throw new Error(`mobile_smoke_status_http_${response.status}`);
  const status = await response.json();
  if (Number.isInteger(status.profileSearchRequests) && status.profileSearchRequests >= minimum) {
    process.stdout.write(`mobile-smoke-api-requests ${status.profileSearchRequests}\n`);
    process.exit(0);
  }
  await new Promise(resolve => setTimeout(resolve, 1000));
}
if (!verified) throw new Error('native_app_did_not_request_mobile_smoke_api');
