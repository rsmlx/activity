import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  assetPrefix: process.env.EDGEONE_PREVIEW_ASSET_PREFIX || undefined,
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  serverExternalPackages: ['word-extractor', 'unpdf'],
};

export default nextConfig;
