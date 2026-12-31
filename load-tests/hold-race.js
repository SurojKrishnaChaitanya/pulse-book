import http from 'k6/http';
import { sleep } from 'k6';
import { Counter } from 'k6/metrics';

const fx = JSON.parse(open('./.data/fixtures.json')); // { baseUrl, doctorId, startTime, tokens[100] }
const created = new Counter('hold_created');
const conflict = new Counter('hold_conflict');
const unexpected = new Counter('hold_unexpected');
http.setResponseCallback(http.expectedStatuses(201, 409));

export const options = {
  scenarios: {
    race: { executor: 'per-vu-iterations', vus: 100, iterations: 1, maxDuration: '30s' },
  },
  thresholds: {
    hold_created: ['count==1'],
    hold_conflict: ['count==99'],
    hold_unexpected: ['count==0'],
    http_req_duration: ['p(95)<500'],
  },
};

export function setup() {
  return { startAt: Date.now() + 2000 };
}

export default function (data) {
  sleep(Math.max(0, (data.startAt - Date.now()) / 1000)); // release all VUs together
  const res = http.post(
    `${fx.baseUrl}/api/v1/bookings/hold`,
    JSON.stringify({ doctorId: fx.doctorId, startTime: fx.startTime }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fx.tokens[__VU - 1]}`,
        'Idempotency-Key': crypto.randomUUID(),
      },
    },
  );
  created.add(res.status === 201 ? 1 : 0);
  conflict.add(res.status === 409 ? 1 : 0);
  unexpected.add(res.status !== 201 && res.status !== 409 ? 1 : 0);
}
