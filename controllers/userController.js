import User from '../models/User.js';
import Author from '../models/Author.js';
import MatrimonyProfile from '../models/MatrimonyProfile.js';
import MatrimonyEnquiry from '../models/MatrimonyEnquiry.js';
import MarketplaceProduct from '../models/MarketplaceProduct.js';
import MarketplaceEnquiry from '../models/MarketplaceEnquiry.js';
import { ROLES } from '../config/constants.js';
import { syncAuthorProfileForUser } from '../utils/authorUserSync.js';

export const getUsers = async (req, res, next) => {
  try {
    const users = await User.find().select('-password -refreshToken').sort({ createdAt: -1 }).lean();
    const authorLinks = await Author.find({
      user: { $in: users.map((u) => u._id) },
    })
      .select('name slug user')
      .lean();
    const byUser = new Map(authorLinks.map((a) => [String(a.user), a]));
    const data = users.map((u) => ({
      ...u,
      authorProfile: byUser.get(String(u._id)) || null,
    }));
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const createUser = async (req, res, next) => {
  try {
    const user = await User.create(req.body);
    const authorProfile = await syncAuthorProfileForUser(user);
    const userObj = user.toObject();
    delete userObj.password;
    res.status(201).json({
      success: true,
      data: { ...userObj, authorProfile: authorProfile || null },
      message: authorProfile
        ? 'User created and linked to article Author list'
        : 'User created',
    });
  } catch (error) {
    next(error);
  }
};

export const updateUser = async (req, res, next) => {
  try {
    const data = { ...req.body };
    if (data.password) delete data.password;

    const user = await User.findByIdAndUpdate(req.params.id, data, {
      new: true,
      runValidators: true,
    }).select('-password');

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    const authorProfile = await syncAuthorProfileForUser(user);
    res.json({
      success: true,
      data: { ...user.toObject(), authorProfile: authorProfile || null },
    });
  } catch (error) {
    next(error);
  }
};

/** Super admin sets a new password for any user (no old password required). */
export const setUserPassword = async (req, res, next) => {
  try {
    const password = String(req.body?.password || '');
    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters',
      });
    }

    const user = await User.findById(req.params.id).select('+password +refreshToken');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.password = password;
    user.refreshToken = undefined;
    await user.save();

    res.json({ success: true, message: 'Password updated' });
  } catch (error) {
    next(error);
  }
};

export const deleteUser = async (req, res, next) => {
  try {
    const id = req.params.id;
    if (String(req.user._id) === String(id)) {
      return res.status(400).json({ success: false, message: 'You cannot delete your own account' });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (user.role === ROLES.SUPER_ADMIN) {
      const others = await User.countDocuments({
        _id: { $ne: user._id },
        role: ROLES.SUPER_ADMIN,
        status: 'active',
      });
      if (others === 0) {
        return res.status(400).json({ success: false, message: 'Cannot delete the last super admin' });
      }
    }

    const profiles = await MatrimonyProfile.find({ createdBy: user._id }).select('_id').lean();
    const profileIds = profiles.map((p) => p._id);
    if (profileIds.length) {
      await MatrimonyEnquiry.deleteMany({
        $or: [
          { profile: { $in: profileIds } },
          { profileOwner: user._id },
          { submittedBy: user._id },
        ],
      });
      await MatrimonyProfile.deleteMany({ createdBy: user._id });
    } else {
      await MatrimonyEnquiry.deleteMany({
        $or: [{ profileOwner: user._id }, { submittedBy: user._id }],
      });
    }

    await MarketplaceEnquiry.deleteMany({ seller: user._id });
    await MarketplaceProduct.deleteMany({ seller: user._id });
    await Author.updateMany({ user: user._id }, { $unset: { user: 1 } });
    await User.findByIdAndDelete(user._id);

    res.json({ success: true, message: 'User deleted' });
  } catch (error) {
    next(error);
  }
};

export const getRoles = (req, res) => {
  res.json({ success: true, data: Object.values(ROLES) });
};
