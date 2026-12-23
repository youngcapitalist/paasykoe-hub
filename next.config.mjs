/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.xn--psykoe-buaa.fi" }],
        destination: "https://xn--psykoe-buaa.fi/:path*",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    const blobBase = process.env.BLOB_BASE;
    if (!blobBase) return [];
    return [
      // Serve TikTok carousel images from the verified paasykoe.fi domain,
      // proxying to the Vercel Blob store. BLOB_BASE is the store base URL
      // e.g. https://<storeid>.public.blob.vercel-storage.com
      {
        source: "/_tiktok/:path*",
        destination: `${blobBase}/:path*`,
      },
    ];
  },
};

export default nextConfig;
