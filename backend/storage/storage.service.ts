import { v2 as cloudinary } from 'cloudinary';
import { AppError } from '../interfaces/error.interface';
import { BACKEND_CONSTANTS } from '../utils/constants';

// Configure Cloudinary with environment variables
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export type RestrictedDeliveryType = 'private' | 'authenticated';

export interface UploadedAssetResult {
  url: string;
  publicId: string;
  resourceType: 'raw' | 'image' | 'video' | 'auto';
  deliveryType: 'private' | 'authenticated' | 'upload';
  format: string;
}

export interface SignedDeliveryAsset {
  publicId: string;
  resourceType: string;
  deliveryType: string;
  format?: string | null;
  mimeType?: string | null;
}

export interface SignedUrlResult {
  signedUrl: string;
  expiresAt: string;
  ttlSeconds: number;
}

export function isRestrictedDeliveryType(deliveryType?: string | null): deliveryType is RestrictedDeliveryType {
  return deliveryType === 'private' || deliveryType === 'authenticated';
}

export function buildAssetReference(deliveryType: string, resourceType: string, publicId: string): string {
  return `cloudinary://${deliveryType}/${resourceType}/${publicId}`;
}

function resolveAssetFormat(asset: { format?: string | null; mimeType?: string | null }): string {
  if (asset.format) return asset.format;
  switch (asset.mimeType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'application/pdf':
      return 'pdf';
    default:
      return '';
  }
}

export const storageService = {
  /**
   * Uploads a file buffer to Cloudinary using `type: 'authenticated'` so neither
   * original files nor derived transformations can be accessed without a signature.
   * Returns a non-secret canonical `cloudinary://` reference instead of a signed `secure_url`.
   */
  async uploadFileDetailed(
    fileBuffer: Buffer,
    fileName: string,
    mimeType: string
  ): Promise<UploadedAssetResult> {
    const resourceType: 'raw' | 'image' = mimeType === 'application/pdf' ? 'raw' : 'image';
    return new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: 'disputex/evidence',
          public_id: fileName,
          resource_type: resourceType,
          type: 'authenticated',
        },
        (error, result) => {
          if (error) {
            console.error('Cloudinary Upload Error:', error);
            return reject(error);
          }
          if (!result) {
            return reject(new Error('Cloudinary failed to return a result.'));
          }
          const actualResourceType =
            (result.resource_type as UploadedAssetResult['resourceType']) || resourceType;
          const actualDeliveryType =
            (result.type as UploadedAssetResult['deliveryType']) || 'authenticated';
          resolve({
            url: buildAssetReference(actualDeliveryType, actualResourceType, result.public_id),
            publicId: result.public_id,
            resourceType: actualResourceType,
            deliveryType: actualDeliveryType,
            format: result.format || resolveAssetFormat({ mimeType }),
          });
        }
      );

      uploadStream.end(fileBuffer);
    });
  },

  /**
   * Uploads a file buffer directly to Cloudinary via a stream.
   * Returns a non-secret canonical reference for the uploaded asset.
   */
  async uploadFile(fileBuffer: Buffer, fileName: string, mimeType: string): Promise<string> {
    const result = await this.uploadFileDetailed(fileBuffer, fileName, mimeType);
    return result.url;
  },

  /**
   * Cleans up a newly uploaded orphan asset ONLY when database persistence fails before acceptance.
   * Passes the exact deliveryType ('authenticated' or 'private') so Cloudinary removes orphans properly.
   */
  async cleanupOrphanUpload(
    publicId: string,
    resourceType: string,
    deliveryType: string = 'authenticated'
  ): Promise<void> {
    if (!publicId) return;
    await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType === 'raw' ? 'raw' : 'image',
      type: deliveryType as any,
    });
  },

  /**
   * Generates a short-lived signed Cloudinary delivery URL from stored metadata (no URL parsing).
   * Supports both 'authenticated' and 'private' delivery types.
   */
  getSignedDeliveryUrlFromMetadata(
    asset: SignedDeliveryAsset,
    ttlSeconds: number = BACKEND_CONSTANTS.SIGNED_URL_TTL_SECONDS
  ): SignedUrlResult {
    const expiresAtEpoch = Math.floor(Date.now() / 1000) + ttlSeconds;
    const resourceType = asset.resourceType === 'raw' ? 'raw' : 'image';
    const format = resolveAssetFormat(asset);

    const signedUrl = cloudinary.utils.private_download_url(asset.publicId, format, {
      resource_type: resourceType,
      type: (asset.deliveryType || 'authenticated') as any,
      expires_at: expiresAtEpoch,
    });

    return {
      signedUrl,
      expiresAt: new Date(expiresAtEpoch * 1000).toISOString(),
      ttlSeconds,
    };
  },

  /**
   * Legacy helper kept only for internal verification of pre-Task-2 public PDFs.
   * Never exposed directly to API clients.
   */
  getSignedDeliveryUrl(url: string): string {
    if (!url || !url.includes('cloudinary.com') || !url.endsWith('.pdf')) {
      return url;
    }

    const urlParts = url.split('/upload/');
    if (urlParts.length === 2) {
      const pathAfterUpload = urlParts[1];
      const publicId = pathAfterUpload.replace(/^v\d+\//, '');

      return cloudinary.utils.private_download_url(publicId, 'pdf', {
        resource_type: 'raw',
        type: 'upload',
        expires_at: Math.floor(Date.now() / 1000) + BACKEND_CONSTANTS.SIGNED_URL_TTL_SECONDS,
      });
    }
    return url;
  },

  /**
   * Downloads the original untransformed file bytes via a short-lived signed URL
   * for SHA-256 integrity verification. Never fetches `cloudinary://` references directly.
   */
  async downloadFileBuffer(
    target:
      | string
      | {
          fileUrl: string;
          publicId?: string | null;
          resourceType?: string | null;
          deliveryType?: string | null;
          format?: string | null;
          mimeType?: string | null;
        }
  ): Promise<Buffer> {
    let deliveryUrl: string;

    if (typeof target === 'string') {
      if (!target || target.startsWith('cloudinary://') || !/^https?:\/\//i.test(target)) {
        throw new AppError('Evidence file URL is missing or not directly downloadable.', 400, 'EVIDENCE_URL_MISSING');
      }
      deliveryUrl = this.getSignedDeliveryUrl(target);
    } else if (target.publicId && isRestrictedDeliveryType(target.deliveryType)) {
      deliveryUrl = this.getSignedDeliveryUrlFromMetadata({
        publicId: target.publicId,
        resourceType: target.resourceType || (target.mimeType === 'application/pdf' ? 'raw' : 'image'),
        deliveryType: target.deliveryType,
        format: target.format,
        mimeType: target.mimeType,
      }).signedUrl;
    } else {
      if (!target.fileUrl || target.fileUrl.startsWith('cloudinary://') || !/^https?:\/\//i.test(target.fileUrl)) {
        throw new AppError('Evidence file URL is missing or not directly downloadable.', 400, 'EVIDENCE_URL_MISSING');
      }
      deliveryUrl = this.getSignedDeliveryUrl(target.fileUrl);
    }

    let response: Response;
    try {
      response = await fetch(deliveryUrl);
    } catch {
      throw new AppError('Failed to retrieve stored evidence file.', 502, 'EVIDENCE_RETRIEVAL_FAILED');
    }

    if (!response.ok) {
      throw new AppError(
        `Failed to retrieve stored evidence file (HTTP ${response.status}).`,
        502,
        'EVIDENCE_RETRIEVAL_FAILED'
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  },
};
