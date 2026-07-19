import { getRepoCode } from '../api';

function applyRepositoryData(data, setters) {
  setters.setRepoData(data);
  setters.setCodeFiles(data.coreContents);
  setters.setFileContents(Object.fromEntries(
    data.coreContents.map((file) => [file.path, file.content]),
  ));
}

export function createProjectLoader(setters) {
  const {
    setSelectedRepo,
    setLoading,
    setError,
    setLoadingStatus,
    setShowTour,
    setTourStep,
  } = setters;

  const handleSelectRepo = async (repo, { isCurrentRequest = () => true } = {}) => {
    setSelectedRepo(repo);
    setLoading(true);
    setError('');

    try {
      const data = await getRepoCode(repo.owner.login, repo.name, (status) => {
        if (isCurrentRequest()) setLoadingStatus(status);
      });
      if (!isCurrentRequest()) return null;
      applyRepositoryData(data, setters);
      if (!localStorage.getItem('tourCompleted')) {
        setShowTour(true);
        setTourStep(0);
      }
      return data;
    } catch (error) {
      if (!isCurrentRequest()) return null;
      setError(error.message || '获取代码失败，请选择其他项目');
      setSelectedRepo(null);
      return null;
    } finally {
      if (isCurrentRequest()) {
        setLoading(false);
        setLoadingStatus('');
      }
    }
  };

  return { handleSelectRepo };
}
