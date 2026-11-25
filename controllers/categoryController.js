import Category from '../models/Category.js';

export const getCategories = async (req, res, next) => {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    if (req.query.districts === 'true') query.isDistrict = true;
    if (req.query.districts === 'false') query.isDistrict = false;
    if (req.query.header === 'true') {
      query.showInHeader = true;
      query.status = query.status || 'active';
    }
    if (req.query.header === 'false') query.showInHeader = false;
    if (req.query.homepage === 'true') {
      query.showOnHomepage = { $ne: false };
      query.isDistrict = false;
      query.status = query.status || 'active';
    }
    if (req.query.homepage === 'false') query.showOnHomepage = false;

    const categories = await Category.find(query).sort({ order: 1, nameTamil: 1 }).lean();
    res.json({ success: true, data: categories });
  } catch (error) {
    next(error);
  }
};

export const getCategoryBySlug = async (req, res, next) => {
  try {
    const category = await Category.findOne({ slug: req.params.slug });
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }
    res.json({ success: true, data: category });
  } catch (error) {
    next(error);
  }
};

export const createCategory = async (req, res, next) => {
  try {
    const category = await Category.create(req.body);
    res.status(201).json({ success: true, data: category });
  } catch (error) {
    next(error);
  }
};

export const updateCategory = async (req, res, next) => {
  try {
    const category = await Category.findByIdAndUpdate(req.params.id, req.body, {
      new: true,
      runValidators: true,
    });
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }
    res.json({ success: true, data: category });
  } catch (error) {
    next(error);
  }
};

export const deleteCategory = async (req, res, next) => {
  try {
    const category = await Category.findByIdAndDelete(req.params.id);
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }
    res.json({ success: true, message: 'Category deleted' });
  } catch (error) {
    next(error);
  }
};
