const BASE = "https://xn--psykoe-buaa.fi";

export default function sitemap() {
  const now = new Date();
  return [
    { url: `${BASE}/`, lastModified: now, changeFrequency: "weekly", priority: 1 },
    { url: `${BASE}/tasotesti`, lastModified: now, changeFrequency: "monthly", priority: 0.9 },
    { url: `${BASE}/todistusvalinta/laskuri`, lastModified: now, changeFrequency: "monthly", priority: 0.9 },
  ];
}
