import http from 'k6/http';
import { check, sleep } from 'k6';

const fx = JSON.parse(open('./.data/fixtures.json')); // { baseUrl, doctorId, from, to, tokens[100] }

export const options = {
  scenarios: {
    discovery: {
      executor: 'constant-vus',
      vus: 10,
      duration: '15s',
    },
  },
  thresholds: {
    http_req_failed: ['rate==0'],
    http_req_duration: ['p(95)<250'],
  },
};

export default function () {
  const token = fx.tokens[(__VU - 1) % fx.tokens.length];
  const url = `${fx.baseUrl}/api/v1/doctors/${fx.doctorId}/slots?from=${encodeURIComponent(fx.from)}&to=${encodeURIComponent(fx.to)}`;
  const res = http.get(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  check(res, {
    'status is 200': (r) => r.status === 200,
    'has slots array': (r) => {
      const body = r.json();
      return Boolean(body && body.success === true && Array.isArray(body.data?.slots));
    },
  });
  sleep(0.1);
}
