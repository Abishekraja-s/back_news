import mongoose from 'mongoose';
import slugify from 'slugify';

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    nameTamil: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true },
    description: { type: String, default: '' },
    image: { type: String, default: '' },
    parent: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', default: null },
    isDistrict: { type: Boolean, default: false },
    order: { type: Number, default: 0 },
    /** When true, category appears in site header / mobile menu nav */
    showInHeader: { type: Boolean, default: true },
    /** When true, category section appears on homepage */
    showOnHomepage: { type: Boolean, default: true },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    seoTitle: { type: String, default: '' },
    metaDescription: { type: String, default: '' },
    focusKeyword: { type: String, default: '' },
  },
  { timestamps: true }
);

categorySchema.index({ status: 1, order: 1 });

export default mongoose.model('Category', categorySchema);
