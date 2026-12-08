import { v2 as cloudinary } from 'cloudinary';
import { AppError } from '../interfaces/error.interface';

// Configure Cloudinary with environment variables
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export interface UploadedAssetResult {
  url: string;
  publicId: string;
  resourceType: 'raw' | 'image' | 'video' | 'auto';
}

export const storageService = {
  /**
   * Uploads a file buffer directly to Cloudinary via a stream and returns URL + asset metadata.
   */
  async uploadFileDetailed(
    fileBuffer: Buffer,
    fileName: string,
    mimeType: string
  ): Promise<UploadedAssetResult> {
    const resourceType: 'raw' | 'auto' = mimeType === 'application/pdf' ? 'raw' : 'auto';
    return new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: 'disputex/evidence',
          public_id: fileName,
          resource_type: resourceType,
        },
        (error, result) => {
          if (error) {
            console.error('Cloudinary Upload Error:', error);
            return reject(error);
          }
          if (!result) {
            return reject(new Error('Cloudinary failed to return a result.'));
          }
          resolve({
            url: result.secure_url,
            publicId: result.public_id,
            resourceType: (result.resource_type as UploadedAssetResult['resourceType']) || resourceType,
          });
        }
      );

      uploadStream.end(fileBuffer);
    });
  },

  /**
   * Uploads a file buffer directly to Cloudinary via a stream.
   * Returns the secure HTTPS URL of the uploaded asset.
   */
  async uploadFile(fileBuffer: Buffer, fileName: string, mimeType: string): Promise<string> {
    const result = await this.uploadFileDetailed(fileBuffer, fileName, mimeType);
    return result.url;
  },

  /**
   * Cleans up a newly uploaded orphan asset ONLY when database persistence fails before acceptance.
   * Never exposed as a normal evidence deletion path.
   */
  async cleanupOrphanUpload(publicId: string, resourceType: string): Promise<void> {
    if (!publicId) return;
    await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType === 'raw' ? 'raw' : 'image',
    });
  },

  /**
   * Generates a secure signed delivery URL for PDFs to bypass restrictive access policies.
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
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      });
    }
    return url;
  },

  /**
   * Downloads the original untransformed file bytes from storage for SHA-256 integrity verification.
   */
  async downloadFileBuffer(url: string): Promise<Buffer> {
    if (!url) {
      throw new AppError('Evidence file URL is missing.', 400, 'EVIDENCE_URL_MISSING');
    }

    const deliveryUrl = this.getSignedDeliveryUrl(url);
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
